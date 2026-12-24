#include "runtime.h"

#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

JSBuffer *js_buffer_from_utf8(const char *str) {
    size_t len = str ? strlen(str) : 0;
    JSBuffer *b = (JSBuffer *)js_alloc((int64_t)sizeof(JSBuffer));
    uint8_t *data = (uint8_t *)js_alloc((int64_t)(len > 0 ? len : 1));
    if (len > 0) memcpy(data, str, len);
    b->data = data;
    b->length = (int64_t)len;
    return b;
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

bool js_buffer_equals(const JSBuffer *a, const JSBuffer *b) {
    if (a == b) return true;
    if (!a || !b || a->length != b->length) return false;
    if (a->length == 0) return true;
    return memcmp(a->data, b->data, (size_t)a->length) == 0;
}

char *js_buffer_to_string(const JSBuffer *b, const char *encoding) {
    if (!b || b->length == 0) return js_str_dup_len("", 0);
    size_t len = (size_t)b->length;
    if (!encoding || encoding[0] == '\0' || strcmp(encoding, "utf8") == 0 || strcmp(encoding, "utf-8") == 0 || strcmp(encoding, "latin1") == 0 || strcmp(encoding, "binary") == 0 || strcmp(encoding, "ascii") == 0) {
        return js_str_dup_len((const char *)b->data, len);
    }
    if (strcmp(encoding, "hex") == 0) {
        static const char hex[] = "0123456789abcdef";
        char *buf = (char *)malloc(len * 2 + 1);
        for (size_t i = 0; i < len; i++) {
            buf[i * 2] = hex[(b->data[i] >> 4) & 0xF];
            buf[i * 2 + 1] = hex[b->data[i] & 0xF];
        }
        buf[len * 2] = '\0';
        char *out = js_str_dup_len(buf, len * 2);
        free(buf);
        return out;
    }
    if (strcmp(encoding, "base64") == 0) {
        static const char b64[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        size_t out_len = ((len + 2) / 3) * 4;
        char *buf = (char *)malloc(out_len + 1);
        size_t o = 0;
        for (size_t i = 0; i < len; i += 3) {
            uint32_t v = (uint32_t)b->data[i] << 16;
            if (i + 1 < len) v |= (uint32_t)b->data[i + 1] << 8;
            if (i + 2 < len) v |= (uint32_t)b->data[i + 2];
            buf[o++] = b64[(v >> 18) & 63];
            buf[o++] = b64[(v >> 12) & 63];
            buf[o++] = (i + 1 < len) ? b64[(v >> 6) & 63] : '=';
            buf[o++] = (i + 2 < len) ? b64[v & 63] : '=';
        }
        buf[o] = '\0';
        char *out = js_str_dup_len(buf, o);
        free(buf);
        return out;
    }
    return js_str_dup_len((const char *)b->data, len);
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
