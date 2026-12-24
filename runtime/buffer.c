#include "runtime.h"

#include <ctype.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static int b64_val(unsigned char c) {
    if (c >= 'A' && c <= 'Z') return c - 'A';
    if (c >= 'a' && c <= 'z') return c - 'a' + 26;
    if (c >= '0' && c <= '9') return c - '0' + 52;
    if (c == '+' || c == '-') return 62;
    if (c == '/' || c == '_') return 63;
    return -1;
}

static JSBuffer *alloc_buf(int64_t len) {
    if (len < 0) js_throw(js_error_new_named("RangeError", "Invalid buffer size"));
    JSBuffer *b = (JSBuffer *)js_alloc((int64_t)sizeof(JSBuffer));
    uint8_t *data = (uint8_t *)js_alloc((int64_t)(len > 0 ? len : 1));
    b->data = data;
    b->length = len;
    return b;
}

static JSBuffer *decode_hex(const char *str) {
    size_t slen = strlen(str);
    size_t n = slen / 2;
    JSBuffer *b = alloc_buf((int64_t)n);
    size_t out = 0;
    for (size_t i = 0; i + 1 < slen; i += 2) {
        int h1 = js_hex_val(str[i]);
        int h2 = js_hex_val(str[i + 1]);
        if (h1 < 0 || h2 < 0) break;
        b->data[out++] = (uint8_t)((h1 << 4) | h2);
    }
    b->length = (int64_t)out;
    return b;
}

static JSBuffer *decode_base64(const char *str) {
    size_t slen = strlen(str);
    uint8_t *tmp = (uint8_t *)js_xmalloc(slen + 4);
    size_t out = 0;
    uint32_t acc = 0;
    int bits = 0;
    for (size_t i = 0; i < slen; i++) {
        unsigned char c = (unsigned char)str[i];
        if (c == '=' || isspace(c)) continue;
        int v = b64_val(c);
        if (v < 0) break;
        acc = (acc << 6) | (uint32_t)v;
        bits += 6;
        if (bits >= 8) {
            bits -= 8;
            tmp[out++] = (uint8_t)((acc >> bits) & 0xFF);
        }
    }
    JSBuffer *b = alloc_buf((int64_t)out);
    if (out > 0) memcpy(b->data, tmp, out);
    free(tmp);
    return b;
}

JSBuffer *js_buffer_from_utf8(const char *str) {
    size_t len = str ? strlen(str) : 0;
    JSBuffer *b = alloc_buf((int64_t)len);
    if (len > 0) memcpy(b->data, str, len);
    return b;
}

JSBuffer *js_buffer_from_string(const char *str, const char *encoding) {
    if (!str) return alloc_buf(0);
    if (!encoding || encoding[0] == '\0' || strcmp(encoding, "utf8") == 0 || strcmp(encoding, "utf-8") == 0) {
        return js_buffer_from_utf8(str);
    }
    if (strcmp(encoding, "hex") == 0) return decode_hex(str);
    if (strcmp(encoding, "base64") == 0 || strcmp(encoding, "base64url") == 0) return decode_base64(str);
    if (strcmp(encoding, "latin1") == 0 || strcmp(encoding, "binary") == 0) {
        size_t len = strlen(str);
        JSBuffer *b = alloc_buf((int64_t)len);
        for (size_t i = 0; i < len; i++) b->data[i] = (uint8_t)str[i];
        return b;
    }
    if (strcmp(encoding, "ascii") == 0) {
        size_t len = strlen(str);
        JSBuffer *b = alloc_buf((int64_t)len);
        for (size_t i = 0; i < len; i++) b->data[i] = (uint8_t)(str[i] & 0x7F);
        return b;
    }
    return js_buffer_from_utf8(str);
}

JSBuffer *js_buffer_alloc(int64_t size, int32_t fill) {
    JSBuffer *b = alloc_buf(size);
    if (size > 0) memset(b->data, fill & 0xFF, (size_t)size);
    return b;
}

JSBuffer *js_buffer_from_array(const JSArray *arr) {
    if (!arr || arr->length == 0) return alloc_buf(0);
    JSBuffer *b = alloc_buf(arr->length);
    const double *nums = (const double *)arr->data;
    for (int64_t i = 0; i < arr->length; i++) {
        b->data[i] = (uint8_t)((int64_t)nums[i] & 0xFF);
    }
    return b;
}

JSBuffer *js_buffer_from_buffer(const JSBuffer *src) {
    if (!src || src->length == 0) return alloc_buf(0);
    JSBuffer *b = alloc_buf(src->length);
    memcpy(b->data, src->data, (size_t)src->length);
    return b;
}

JSBuffer *js_buffer_concat(const JSArray *list) {
    if (!list || list->length == 0) return alloc_buf(0);
    JSBuffer *const *items = (JSBuffer *const *)list->data;
    int64_t total = 0;
    for (int64_t i = 0; i < list->length; i++) {
        if (items[i] && items[i]->length > 0) total += items[i]->length;
    }
    JSBuffer *out = alloc_buf(total);
    int64_t pos = 0;
    for (int64_t i = 0; i < list->length; i++) {
        if (items[i] && items[i]->length > 0) {
            memcpy(out->data + pos, items[i]->data, (size_t)items[i]->length);
            pos += items[i]->length;
        }
    }
    return out;
}

double js_buffer_byte_length(const char *str, const char *encoding) {
    JSBuffer *b = js_buffer_from_string(str, encoding);
    return (double)b->length;
}

double js_buffer_compare(const JSBuffer *a, const JSBuffer *b) {
    int64_t la = a ? a->length : 0;
    int64_t lb = b ? b->length : 0;
    int64_t min_l = la < lb ? la : lb;
    if (min_l > 0) {
        int c = memcmp(a->data, b->data, (size_t)min_l);
        if (c < 0) return -1.0;
        if (c > 0) return 1.0;
    }
    if (la < lb) return -1.0;
    if (la > lb) return 1.0;
    return 0.0;
}

double js_buffer_length(const JSBuffer *b) {
    return b ? (double)b->length : 0.0;
}

double js_buffer_at(const JSBuffer *b, double idx_d) {
    if (!b) return 0.0;
    int64_t idx = (int64_t)idx_d;
    if (idx < 0 || idx >= b->length) return 0.0;
    return (double)b->data[idx];
}

void js_buffer_set(JSBuffer *b, double idx_d, double val_d) {
    if (!b) return;
    int64_t idx = (int64_t)idx_d;
    if (idx < 0 || idx >= b->length) return;
    b->data[idx] = (uint8_t)((int64_t)val_d & 0xFF);
}

JSBuffer *js_buffer_subarray(const JSBuffer *b, double start_d, uint8_t has_end, double end_d) {
    if (!b) return alloc_buf(0);
    int64_t len = b->length;
    int64_t st = (int64_t)start_d;
    int64_t en = has_end ? (int64_t)end_d : len;
    if (st < 0) st = len + st;
    if (st < 0) st = 0;
    if (st > len) st = len;
    if (en < 0) en = len + en;
    if (en < 0) en = 0;
    if (en > len) en = len;
    if (en <= st) return alloc_buf(0);
    JSBuffer *sub = alloc_buf(en - st);
    memcpy(sub->data, b->data + st, (size_t)(en - st));
    return sub;
}

double js_buffer_copy(
    const JSBuffer *src,
    JSBuffer *dst,
    int64_t dst_start,
    int64_t src_start,
    uint8_t has_end,
    int64_t src_end
) {
    if (!src || !dst) return 0.0;
    if (dst_start < 0) dst_start = 0;
    if (src_start < 0) src_start = 0;
    int64_t se = has_end ? src_end : src->length;
    if (se > src->length) se = src->length;
    if (dst_start >= dst->length || src_start >= se) return 0.0;
    int64_t n = se - src_start;
    if (dst_start + n > dst->length) n = dst->length - dst_start;
    memmove(dst->data + dst_start, src->data + src_start, (size_t)n);
    return (double)n;
}

void js_buffer_fill(JSBuffer *b, int32_t byte_val) {
    if (!b || b->length <= 0) return;
    memset(b->data, byte_val & 0xFF, (size_t)b->length);
}

double js_buffer_write(JSBuffer *b, const char *str, int64_t offset, const char *encoding) {
    if (!b || !str || offset < 0 || offset >= b->length) return 0.0;
    JSBuffer *tmp = js_buffer_from_string(str, encoding);
    int64_t n = tmp->length;
    if (offset + n > b->length) n = b->length - offset;
    if (n > 0) memcpy(b->data + offset, tmp->data, (size_t)n);
    return (double)n;
}

double js_buffer_index_of(const JSBuffer *b, const char *needle) {
    if (!b || !needle) return -1.0;
    size_t nlen = strlen(needle);
    if (nlen == 0) return 0.0;
    if ((int64_t)nlen > b->length) return -1.0;
    for (int64_t i = 0; i <= b->length - (int64_t)nlen; i++) {
        if (memcmp(b->data + i, needle, nlen) == 0) return (double)i;
    }
    return -1.0;
}

bool js_buffer_includes(const JSBuffer *b, const char *needle) {
    return js_buffer_index_of(b, needle) >= 0.0;
}

bool js_buffer_equals(const JSBuffer *a, const JSBuffer *b) {
    if (a == b) return true;
    if (!a || !b || a->length != b->length) return false;
    if (a->length == 0) return true;
    return memcmp(a->data, b->data, (size_t)a->length) == 0;
}

bool js_buffer_is_ascii(const JSBuffer *b) {
    if (!b) return true;
    for (int64_t i = 0; i < b->length; i++) {
        if (b->data[i] >= 0x80) return false;
    }
    return true;
}

bool js_buffer_is_utf8(const JSBuffer *b) {
    if (!b) return true;
    const uint8_t *s = b->data;
    int64_t n = b->length;
    int64_t i = 0;
    while (i < n) {
        uint8_t c = s[i];
        if (c < 0x80) {
            i++;
        } else if ((c & 0xE0) == 0xC0) {
            if (c < 0xC2 || i + 1 >= n || (s[i + 1] & 0xC0) != 0x80) return false;
            i += 2;
        } else if ((c & 0xF0) == 0xE0) {
            if (i + 2 >= n || (s[i + 1] & 0xC0) != 0x80 || (s[i + 2] & 0xC0) != 0x80) return false;
            if (c == 0xE0 && s[i + 1] < 0xA0) return false;
            if (c == 0xED && s[i + 1] >= 0xA0) return false; // surrogate
            i += 3;
        } else if ((c & 0xF8) == 0xF0) {
            if (c > 0xF4 || i + 3 >= n || (s[i + 1] & 0xC0) != 0x80 || (s[i + 2] & 0xC0) != 0x80 || (s[i + 3] & 0xC0) != 0x80) return false;
            if (c == 0xF0 && s[i + 1] < 0x90) return false;
            if (c == 0xF4 && s[i + 1] >= 0x90) return false;
            i += 4;
        } else {
            return false;
        }
    }
    return true;
}

char *js_buffer_to_string(const JSBuffer *b, const char *encoding) {
    if (!b || b->length == 0) return js_str_dup_len("", 0);
    size_t len = (size_t)b->length;
    if (!encoding || encoding[0] == '\0' || strcmp(encoding, "utf8") == 0 || strcmp(encoding, "utf-8") == 0 || strcmp(encoding, "latin1") == 0 || strcmp(encoding, "binary") == 0 || strcmp(encoding, "ascii") == 0) {
        return js_str_dup_len((const char *)b->data, len);
    }
    if (strcmp(encoding, "hex") == 0) {
        static const char hex[] = "0123456789abcdef";
        char *buf = (char *)js_xmalloc(len * 2 + 1);
        for (size_t i = 0; i < len; i++) {
            buf[i * 2] = hex[(b->data[i] >> 4) & 0xF];
            buf[i * 2 + 1] = hex[b->data[i] & 0xF];
        }
        buf[len * 2] = '\0';
        char *out = js_str_dup_len(buf, len * 2);
        free(buf);
        return out;
    }
    if (strcmp(encoding, "base64") == 0 || strcmp(encoding, "base64url") == 0) {
        int is_url = strcmp(encoding, "base64url") == 0;
        static const char b64_std[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        static const char b64_url[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
        const char *b64 = is_url ? b64_url : b64_std;
        size_t out_len = ((len + 2) / 3) * 4;
        char *buf = (char *)js_xmalloc(out_len + 1);
        size_t o = 0;
        for (size_t i = 0; i < len; i += 3) {
            uint32_t v = (uint32_t)b->data[i] << 16;
            if (i + 1 < len) v |= (uint32_t)b->data[i + 1] << 8;
            if (i + 2 < len) v |= (uint32_t)b->data[i + 2];
            buf[o++] = b64[(v >> 18) & 63];
            buf[o++] = b64[(v >> 12) & 63];
            if (i + 1 < len) buf[o++] = b64[(v >> 6) & 63];
            else if (!is_url) buf[o++] = '=';
            if (i + 2 < len) buf[o++] = b64[v & 63];
            else if (!is_url) buf[o++] = '=';
        }
        buf[o] = '\0';
        char *out = js_str_dup_len(buf, o);
        free(buf);
        return out;
    }
    return js_str_dup_len((const char *)b->data, len);
}

char *js_buffer_btoa(const char *str) {
    JSBuffer *b = js_buffer_from_string(str, "latin1");
    return js_buffer_to_string(b, "base64");
}

char *js_buffer_atob(const char *b64) {
    JSBuffer *b = decode_base64(b64 ? b64 : "");
    return js_buffer_to_string(b, "latin1");
}

JSBuffer *js_buffer_transcode(const JSBuffer *src, const char *from_enc, const char *to_enc) {
    if (!src) return alloc_buf(0);
    char *s = js_buffer_to_string(src, from_enc);
    return js_buffer_from_string(s, to_enc);
}

void js_print_buffer(const JSBuffer *b) {
    if (!b || b->length == 0) {
        js_print_string("<Buffer >");
        return;
    }
    js_print_string("<Buffer");
    int64_t show = b->length < 50 ? b->length : 50;
    char tmp[8];
    for (int64_t i = 0; i < show; i++) {
        snprintf(tmp, sizeof(tmp), " %02x", b->data[i]);
        js_print_string(tmp);
    }
    if (b->length > 50) {
        char more[64];
        snprintf(more, sizeof(more), " ... %lld more bytes", (long long)(b->length - 50));
        js_print_string(more);
    }
    js_print_string(">");
}

// Blob / File
JSBlob *js_blob_new(const JSBuffer *data, const char *type, const char *name) {
    JSBlob *bl = (JSBlob *)js_alloc((int64_t)sizeof(JSBlob));
    bl->data = data ? js_buffer_from_buffer(data) : alloc_buf(0);
    bl->type = type ? js_str_dup_len(type, strlen(type)) : js_str_dup_len("", 0);
    bl->name = name ? js_str_dup_len(name, strlen(name)) : js_str_dup_len("", 0);
    return bl;
}

double js_blob_size(const JSBlob *bl) { return bl && bl->data ? (double)bl->data->length : 0.0; }
const char *js_blob_type(const JSBlob *bl) { return bl ? bl->type : ""; }
const char *js_blob_name(const JSBlob *bl) { return bl ? bl->name : ""; }
JSBuffer *js_blob_bytes(const JSBlob *bl) { return bl ? js_buffer_from_buffer(bl->data) : alloc_buf(0); }
char *js_blob_text(const JSBlob *bl) { return bl ? js_buffer_to_string(bl->data, "utf8") : js_str_dup_len("", 0); }
static JSPromise *make_fulfilled_ptr_promise(void *ptr) {
    JSPromise *p = js_promise_new((int64_t)sizeof(void *));
    void **slot = (void **)js_promise_fulfill_slot(p);
    *slot = ptr;
    js_promise_notify_fulfilled(p);
    return p;
}
JSPromise *js_blob_bytes_promise(const JSBlob *bl) { return make_fulfilled_ptr_promise(js_blob_bytes(bl)); }
JSPromise *js_blob_text_promise(const JSBlob *bl) { return make_fulfilled_ptr_promise(js_blob_text(bl)); }
JSBlob *js_blob_slice(const JSBlob *bl, double start_d, uint8_t has_end, double end_d, const char *type) {
    JSBuffer *sub = bl ? js_buffer_subarray(bl->data, start_d, has_end, end_d) : alloc_buf(0);
    return js_blob_new(sub, type ? type : "", "");
}
