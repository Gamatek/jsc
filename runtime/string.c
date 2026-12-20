#include "runtime.h"
#include <ctype.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

char *js_str_dup_len(const char *src, size_t len) {
    char *out = (char *)js_alloc((int64_t)(len + 1));
    if (len > 0) memcpy(out, src, len);
    out[len] = '\0';
    return out;
}

char *js_string_concat(const char *a, const char *b) {
    const char *sa = a != NULL ? a : "";
    const char *sb = b != NULL ? b : "";
    size_t len_a = strlen(sa);
    size_t len_b = strlen(sb);

    char *result = (char *)js_alloc((int64_t)(len_a + len_b + 1));

    memcpy(result, sa, len_a);
    memcpy(result + len_a, sb, len_b + 1);
    return result;
}

bool js_string_eq(const char *a, const char *b) {
    if (a == b) return true;
    const char *sa = a != NULL ? a : "";
    const char *sb = b != NULL ? b : "";
    return strcmp(sa, sb) == 0;
}

double js_string_length(const char *str) {
    return str != NULL ? (double)strlen(str) : 0.0;
}

static char js_single_chars[256][2];
static bool js_single_chars_init = false;

static char *js_intern_byte(unsigned char c) {
    if (!js_single_chars_init) {
        for (int i = 0; i < 256; i++) {
            js_single_chars[i][0] = (char)i;
            js_single_chars[i][1] = '\0';
        }
        js_single_chars_init = true;
    }
    return js_single_chars[c];
}

char *js_string_at(const char *str, double idx_d) {
    if (str == NULL || isnan(idx_d) || isinf(idx_d) || idx_d < 0.0) return js_intern_byte(0);
    int64_t idx = js_to_clamped_index(idx_d, 0, INT64_MAX - 1);
    for (int64_t i = 0; i <= idx; i++) {
        if (str[i] == '\0') return js_intern_byte(0);
    }
    return js_intern_byte((unsigned char)str[idx]);
}

double js_string_char_code_at(const char *str, double idx_d) {
    if (str == NULL || isnan(idx_d) || isinf(idx_d)) return NAN;
    int64_t len = (int64_t)strlen(str);
    int64_t idx = js_to_clamped_index(idx_d, -1, len);
    if (idx < 0 || idx >= len) return NAN;
    return (double)(unsigned char)str[idx];
}

char *js_string_from_char_code(double code_d) {
    unsigned char ch = (unsigned char)(js_to_int32(code_d) & 0xFF);
    return js_intern_byte(ch);
}

char *js_string_slice(const char *str, double start_d, uint8_t has_end, double end_d) {
    const char *s = str != NULL ? str : "";
    int64_t len = (int64_t)strlen(s);
    int64_t start = js_to_clamped_index(start_d, -len, len);
    int64_t end = (has_end & 1) ? js_to_clamped_index(end_d, -len, len) : len;

    if (start < 0) start = len + start;
    if (start < 0) start = 0;
    if (start > len) start = len;

    if (end < 0) end = len + end;
    if (end < 0) end = 0;
    if (end > len) end = len;

    if (end <= start) return js_str_dup_len("", 0);
    return js_str_dup_len(s + start, (size_t)(end - start));
}

char *js_string_substring(const char *str, double start_d, uint8_t has_end, double end_d) {
    const char *s = str != NULL ? str : "";
    int64_t len = (int64_t)strlen(s);
    int64_t start = js_to_clamped_index(start_d, 0, len);
    int64_t end = (has_end & 1) ? js_to_clamped_index(end_d, 0, len) : len;

    if (start > end) {
        int64_t tmp = start;
        start = end;
        end = tmp;
    }
    return js_str_dup_len(s + start, (size_t)(end - start));
}

double js_string_index_of(const char *str, const char *needle) {
    const char *s = str != NULL ? str : "";
    const char *n = needle != NULL ? needle : "";
    if (*n == '\0') return 0.0;
    const char *found = strstr(s, n);
    return found != NULL ? (double)(found - s) : -1.0;
}

bool js_string_includes(const char *str, const char *needle) {
    return js_string_index_of(str, needle) >= 0.0;
}

bool js_string_starts_with(const char *str, const char *prefix) {
    const char *s = str != NULL ? str : "";
    const char *p = prefix != NULL ? prefix : "";
    return strncmp(s, p, strlen(p)) == 0;
}

bool js_string_ends_with(const char *str, const char *suffix) {
    const char *s = str != NULL ? str : "";
    const char *suf = suffix != NULL ? suffix : "";
    size_t slen = strlen(s);
    size_t suflen = strlen(suf);
    if (suflen > slen) return false;
    return memcmp(s + (slen - suflen), suf, suflen) == 0;
}

char *js_string_trim(const char *str) {
    const char *s = str != NULL ? str : "";
    size_t len = strlen(s);
    size_t start = 0;
    while (start < len && isspace((unsigned char)s[start])) start++;
    size_t end = len;
    while (end > start && isspace((unsigned char)s[end - 1])) end--;
    return js_str_dup_len(s + start, end - start);
}

char *js_string_to_upper(const char *str) {
    const char *s = str != NULL ? str : "";
    size_t len = strlen(s);
    char *out = (char *)js_alloc((int64_t)(len + 1));
    for (size_t i = 0; i < len; i++) out[i] = (char)toupper((unsigned char)s[i]);
    out[len] = '\0';
    return out;
}

char *js_string_to_lower(const char *str) {
    const char *s = str != NULL ? str : "";
    size_t len = strlen(s);
    char *out = (char *)js_alloc((int64_t)(len + 1));
    for (size_t i = 0; i < len; i++) out[i] = (char)tolower((unsigned char)s[i]);
    out[len] = '\0';
    return out;
}

char *js_string_repeat(const char *str, double count_d) {
    const char *s = str != NULL ? str : "";
    if (!isfinite(count_d)) {
        js_throw(js_error_new_named("RangeError", "Invalid count value"));
    }
    int64_t count = js_to_clamped_index(count_d, 0, INT64_MAX / 2);
    if (count <= 0) return js_str_dup_len("", 0);
    size_t len = strlen(s);
    if (len == 0) return js_str_dup_len("", 0);
    if ((size_t)count > (SIZE_MAX - 1) / len) {
        js_throw(js_error_new_named("RangeError", "Invalid string length"));
    }
    size_t total = len * (size_t)count;
    char *out = (char *)js_alloc((int64_t)(total + 1));
    memcpy(out, s, len);
    size_t filled = len;
    while (filled < total) {
        size_t chunk = total - filled;
        if (chunk > filled) chunk = filled;
        memcpy(out + filled, out, chunk);
        filled += chunk;
    }
    out[total] = '\0';
    return out;
}

JSArray *js_string_split(const char *str, const char *sep) {
    const char *s = str != NULL ? str : "";
    const char *d = sep != NULL ? sep : "";
    size_t slen = strlen(s);
    size_t dlen = strlen(d);
    JSArray *arr = js_array_new(8, dlen == 0 ? (int64_t)(slen > 4 ? slen : 4) : 4);

    if (dlen == 0) {
        for (size_t i = 0; i < slen; i++) {
            char **slot = (char **)js_array_push_slot(arr);
            *slot = js_intern_byte((unsigned char)s[i]);
        }
        return arr;
    }

    const char *cur = s;
    while (true) {
        const char *hit = strstr(cur, d);
        if (hit == NULL) {
            char **slot = (char **)js_array_push_slot(arr);
            *slot = js_str_dup_len(cur, strlen(cur));
            break;
        }
        char **slot = (char **)js_array_push_slot(arr);
        *slot = js_str_dup_len(cur, (size_t)(hit - cur));
        cur = hit + dlen;
    }
    return arr;
}

typedef struct {
    char *buf;
    size_t len;
    size_t cap;
} JSStringBuilder;

static void js_sb_append_len(JSStringBuilder *sb, const char *str, size_t slen);

char *js_string_replace(const char *str, const char *search, const char *rep, uint8_t replace_all) {
    const char *s = str != NULL ? str : "";
    const char *f = search != NULL ? search : "";
    const char *r = rep != NULL ? rep : "";
    size_t slen = strlen(s);
    size_t flen = strlen(f);
    size_t rlen = strlen(r);

    if (flen == 0) {
        if (!(replace_all & 1)) return js_string_concat(r, s);
        if (rlen == 0) return js_str_dup_len(s, slen);
        size_t out_len = slen + (slen + 1) * rlen;
        char *out = (char *)js_alloc((int64_t)(out_len + 1));
        char *dst = out;
        for (size_t i = 0; i < slen; i++) {
            memcpy(dst, r, rlen);
            dst += rlen;
            *dst++ = s[i];
        }
        memcpy(dst, r, rlen);
        dst[rlen] = '\0';
        return out;
    }

    const char *hit = strstr(s, f);
    if (hit == NULL) return js_str_dup_len(s, slen);

    if (!(replace_all & 1)) {
        size_t prefix = (size_t)(hit - s);
        size_t tail = slen - prefix - flen;
        char *out = (char *)js_alloc((int64_t)(prefix + rlen + tail + 1));
        memcpy(out, s, prefix);
        memcpy(out + prefix, r, rlen);
        memcpy(out + prefix + rlen, hit + flen, tail + 1);
        return out;
    }

    void *sb = js_sb_new((int64_t)(slen + 16));
    const char *cur = s;
    while (hit != NULL) {
        js_sb_append_len((JSStringBuilder *)sb, cur, (size_t)(hit - cur));
        js_sb_append_len((JSStringBuilder *)sb, r, rlen);
        cur = hit + flen;
        hit = strstr(cur, f);
    }
    js_sb_append_len((JSStringBuilder *)sb, cur, strlen(cur));
    return js_sb_finish(sb);
}

char *js_json_escape_string(const char *str) {
    const char *s = str != NULL ? str : "";
    size_t len = strlen(s);
    size_t cap = len * 6 + 3;
    char *out = (char *)js_alloc((int64_t)cap);
    size_t pos = 0;
    out[pos++] = '"';
    for (size_t i = 0; i < len; i++) {
        unsigned char c = (unsigned char)s[i];
        if (c == '"') { out[pos++] = '\\'; out[pos++] = '"'; }
        else if (c == '\\') { out[pos++] = '\\'; out[pos++] = '\\'; }
        else if (c == '\b') { out[pos++] = '\\'; out[pos++] = 'b'; }
        else if (c == '\f') { out[pos++] = '\\'; out[pos++] = 'f'; }
        else if (c == '\n') { out[pos++] = '\\'; out[pos++] = 'n'; }
        else if (c == '\r') { out[pos++] = '\\'; out[pos++] = 'r'; }
        else if (c == '\t') { out[pos++] = '\\'; out[pos++] = 't'; }
        else if (c < 0x20) {
            pos += (size_t)snprintf(out + pos, cap - pos, "\\u%04x", c);
        } else {
            out[pos++] = (char)c;
        }
    }
    out[pos++] = '"';
    out[pos] = '\0';
    return out;
}

void *js_sb_new(int64_t initial_cap) {
    JSStringBuilder *sb = (JSStringBuilder *)js_alloc((int64_t)sizeof(JSStringBuilder));
    sb->cap = initial_cap > 32 ? (size_t)initial_cap : 64;
    sb->len = 0;
    sb->buf = (char *)malloc(sb->cap);
    if (sb->buf == NULL) {
        fputs("Fatal: out of memory in js_sb_new\n", stderr);
        exit(1);
    }
    sb->buf[0] = '\0';
    return sb;
}

void js_sb_append(void *sb_ptr, const char *str) {
    if (str == NULL || *str == '\0') return;
    JSStringBuilder *sb = (JSStringBuilder *)sb_ptr;
    size_t slen = strlen(str);
    if (sb->len + slen + 1 > sb->cap) {
        size_t new_cap = sb->cap * 2;
        while (new_cap < sb->len + slen + 1) new_cap *= 2;
        char *next = (char *)realloc(sb->buf, new_cap);
        if (next == NULL) {
            fputs("Fatal: out of memory in js_sb_append\n", stderr);
            exit(1);
        }
        sb->buf = next;
        sb->cap = new_cap;
    }
    memcpy(sb->buf + sb->len, str, slen + 1);
    sb->len += slen;
}

static void js_sb_append_len(JSStringBuilder *sb, const char *str, size_t slen) {
    if (slen == 0) return;
    if (sb->len + slen + 1 > sb->cap) {
        size_t new_cap = sb->cap * 2;
        while (new_cap < sb->len + slen + 1) new_cap *= 2;
        char *next = (char *)realloc(sb->buf, new_cap);
        if (next == NULL) {
            fputs("Fatal: out of memory in js_sb_append_len\n", stderr);
            exit(1);
        }
        sb->buf = next;
        sb->cap = new_cap;
    }
    memcpy(sb->buf + sb->len, str, slen);
    sb->len += slen;
    sb->buf[sb->len] = '\0';
}

void js_sb_append_number(void *sb_ptr, double value, uint8_t json_mode) {
    JSStringBuilder *sb = (JSStringBuilder *)sb_ptr;
    if (!isfinite(value)) {
        if (json_mode & 1) {
            js_sb_append_len(sb, "null", 4);
        } else if (isnan(value)) {
            js_sb_append_len(sb, "NaN", 3);
        } else if (value < 0) {
            js_sb_append_len(sb, "-Infinity", 9);
        } else {
            js_sb_append_len(sb, "Infinity", 8);
        }
        return;
    }
    if (value == 0.0) {
        js_sb_append_len(sb, "0", 1);
        return;
    }
    char buf[64];
    size_t len;
    if (fabs(value) <= 9007199254740991.0 && trunc(value) == value) {
        len = js_i64_to_buf((int64_t)value, buf);
    } else {
        len = (size_t)snprintf(buf, sizeof(buf), "%.15g", value);
    }
    js_sb_append_len(sb, buf, len);
}

char *js_sb_finish(void *sb_ptr) {
    JSStringBuilder *sb = (JSStringBuilder *)sb_ptr;
    char *out = js_str_dup_len(sb->buf, sb->len);
    free(sb->buf);
    sb->buf = NULL;
    sb->len = 0;
    sb->cap = 0;
    return out;
}
