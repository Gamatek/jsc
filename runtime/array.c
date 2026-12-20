#include "runtime.h"
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static size_t js_checked_mul_bytes(int64_t count, int64_t elem_size) {
    if (count < 0 || elem_size <= 0) {
        js_throw(js_error_new_named("RangeError", "Invalid array length"));
    }
    size_t res = 0;
    if (__builtin_mul_overflow((size_t)count, (size_t)elem_size, &res)) {
        js_throw(js_error_new_named("RangeError", "Array byte size overflow"));
    }
    return res;
}

int64_t js_to_index(double value) {
    return js_to_clamped_index(value, -1, INT64_MAX - 1);
}

JSArray *js_array_new(int64_t elem_size, int64_t initial_cap) {
    JSArray *arr = (JSArray *)js_alloc((int64_t)sizeof(JSArray));
    arr->elem_size = elem_size > 0 ? elem_size : 8;
    arr->length = 0;
    arr->capacity = initial_cap > 0 ? initial_cap : 4;
    size_t bytes = js_checked_mul_bytes(arr->capacity, arr->elem_size);
    arr->data = (uint8_t *)calloc(1, bytes);
    if (arr->data == NULL) {
        fputs("Fatal: out of memory in js_array_new\n", stderr);
        exit(1);
    }
    return arr;
}

JSArray *js_array_new_sized(int64_t elem_size, int64_t length) {
    if (length < 0) {
        js_throw(js_error_new_named("RangeError", "Invalid array length"));
    }
    JSArray *arr = js_array_new(elem_size, length > 4 ? length : 4);
    arr->length = length;
    return arr;
}

JSArray *js_array_concat(JSArray *a, JSArray *b) {
    int64_t total = a->length + b->length;
    JSArray *out = js_array_new(a->elem_size, total > 4 ? total : 4);
    if (a->length > 0) {
        memcpy(out->data, a->data, (size_t)(a->length * a->elem_size));
    }
    if (b->length > 0) {
        memcpy(out->data + (a->length * a->elem_size), b->data, (size_t)(b->length * b->elem_size));
    }
    out->length = total;
    return out;
}

double js_array_length(JSArray *arr) {
    return (double)arr->length;
}

int64_t js_array_length_i64(JSArray *arr) {
    return arr->length;
}

void js_array_oob(int64_t index, int64_t length) {
    char msg[128];
    snprintf(msg, sizeof(msg), "array index %lld out of bounds (length %lld)",
             (long long)index, (long long)length);
    js_throw(js_error_new_named("RangeError", js_str_dup_len(msg, strlen(msg))));
}

void *js_array_elem_ptr(JSArray *arr, int64_t index) {
    if (index < 0 || index >= arr->length) {
        js_array_oob(index, arr->length);
    }
    return arr->data + (index * arr->elem_size);
}

void *js_array_push_slot(JSArray *arr) {
    if (arr->length >= arr->capacity) {
        int64_t new_cap = arr->capacity > 0 ? arr->capacity * 2 : 4;
        size_t bytes = js_checked_mul_bytes(new_cap, arr->elem_size);
        uint8_t *new_data = (uint8_t *)realloc(arr->data, bytes);
        if (new_data == NULL) {
            fputs("Fatal: out of memory in js_array_push_slot\n", stderr);
            exit(1);
        }
        arr->data = new_data;
        arr->capacity = new_cap;
    }
    void *slot = arr->data + (arr->length * arr->elem_size);
    arr->length++;
    return slot;
}

void *js_array_pop_slot(JSArray *arr) {
    if (arr->length <= 0) {
        js_throw(js_error_new_named("RangeError", "cannot pop from empty array"));
    }
    arr->length--;
    return arr->data + (arr->length * arr->elem_size);
}

void *js_array_shift_slot(JSArray *arr) {
    if (arr->length <= 0) {
        js_throw(js_error_new_named("RangeError", "cannot shift from empty array"));
    }
    void *copy = js_alloc(arr->elem_size);
    memcpy(copy, arr->data, (size_t)arr->elem_size);
    arr->length--;
    if (arr->length > 0) {
        memmove(arr->data, arr->data + arr->elem_size, (size_t)(arr->length * arr->elem_size));
    }
    return copy;
}

void *js_array_unshift_slot(JSArray *arr) {
    if (arr->length >= arr->capacity) {
        int64_t new_cap = arr->capacity > 0 ? arr->capacity * 2 : 4;
        size_t bytes = js_checked_mul_bytes(new_cap, arr->elem_size);
        uint8_t *new_data = (uint8_t *)realloc(arr->data, bytes);
        if (new_data == NULL) {
            fputs("Fatal: out of memory in js_array_unshift_slot\n", stderr);
            exit(1);
        }
        arr->data = new_data;
        arr->capacity = new_cap;
    }
    if (arr->length > 0) {
        memmove(arr->data + arr->elem_size, arr->data, (size_t)(arr->length * arr->elem_size));
    }
    arr->length++;
    return arr->data;
}

JSArray *js_array_reverse(JSArray *arr) {
    if (arr->length <= 1) return arr;
    uint8_t stack_tmp[64];
    uint8_t *tmp = (size_t)arr->elem_size <= sizeof(stack_tmp)
        ? stack_tmp
        : (uint8_t *)malloc((size_t)arr->elem_size);
    if (tmp == NULL) {
        fputs("Fatal: out of memory in js_array_reverse\n", stderr);
        exit(1);
    }
    int64_t left = 0;
    int64_t right = arr->length - 1;
    while (left < right) {
        uint8_t *a = arr->data + (left * arr->elem_size);
        uint8_t *b = arr->data + (right * arr->elem_size);
        memcpy(tmp, a, (size_t)arr->elem_size);
        memcpy(a, b, (size_t)arr->elem_size);
        memcpy(b, tmp, (size_t)arr->elem_size);
        left++;
        right--;
    }
    if (tmp != stack_tmp) free(tmp);
    return arr;
}

JSArray *js_array_slice(JSArray *arr, double start_d, uint8_t has_end, double end_d) {
    int64_t len = arr->length;
    int64_t start = js_to_clamped_index(start_d, -len, len);
    int64_t end = (has_end & 1) ? js_to_clamped_index(end_d, -len, len) : len;

    if (start < 0) start = len + start;
    if (start < 0) start = 0;
    if (start > len) start = len;

    if (end < 0) end = len + end;
    if (end < 0) end = 0;
    if (end > len) end = len;

    int64_t count = end > start ? end - start : 0;
    JSArray *out = js_array_new(arr->elem_size, count > 0 ? count : 4);
    if (count > 0) {
        memcpy(out->data, arr->data + (start * arr->elem_size), (size_t)(count * arr->elem_size));
        out->length = count;
    }
    return out;
}

typedef struct {
    uint8_t *src_init;
    uint8_t *tmp_buf;
    int64_t len;
    int64_t elem_size;
    JSArrayCmpFn cmp;
    void *env;
    uint8_t *result_buf;
} JSSortCtx;

static void js_array_sort_body(void *raw_ctx) {
    JSSortCtx *ctx = (JSSortCtx *)raw_ctx;
    uint8_t *src = ctx->src_init;
    uint8_t *dst = ctx->tmp_buf;
    int64_t len = ctx->len;
    int64_t es = ctx->elem_size;

    for (int64_t width = 1; width < len; width *= 2) {
        int64_t two_w = width * 2;
        for (int64_t left = 0; left < len; left += two_w) {
            int64_t mid = left + width < len ? left + width : len;
            int64_t right = left + two_w < len ? left + two_w : len;
            int64_t i = left;
            int64_t j = mid;
            int64_t k = left;
            while (k < right) {
                bool take_i;
                if (i < mid && j < right) {
                    double c = ctx->cmp(ctx->env, src + i * es, src + j * es);
                    take_i = !(c > 0.0);
                } else {
                    take_i = (i < mid);
                }
                if (take_i) {
                    memcpy(dst + k * es, src + i * es, (size_t)es);
                    i++;
                } else {
                    memcpy(dst + k * es, src + j * es, (size_t)es);
                    j++;
                }
                k++;
            }
        }
        uint8_t *swap = src;
        src = dst;
        dst = swap;
    }
    ctx->result_buf = src;
}

void js_array_sort(JSArray *arr, JSArrayCmpFn cmp, void *env) {
    int64_t len = arr->length;
    if (len <= 1) return;
    int64_t es = arr->elem_size;
    size_t total_bytes = js_checked_mul_bytes(len, es);
    uint8_t *snapshot = (uint8_t *)malloc(total_bytes);
    uint8_t *tmp_buf = (uint8_t *)malloc(total_bytes);
    if (snapshot == NULL || tmp_buf == NULL) {
        free(snapshot);
        free(tmp_buf);
        fputs("Fatal: out of memory in js_array_sort\n", stderr);
        exit(1);
    }
    memcpy(snapshot, arr->data, total_bytes);

    JSSortCtx ctx;
    ctx.src_init = snapshot;
    ctx.tmp_buf = tmp_buf;
    ctx.len = len;
    ctx.elem_size = es;
    ctx.cmp = cmp;
    ctx.env = env;
    ctx.result_buf = snapshot;

    bool threw = js_try_exec(js_array_sort_body, &ctx);
    if (!threw) {
        int64_t copy_len = arr->length < len ? arr->length : len;
        if (copy_len > 0) {
            memcpy(arr->data, ctx.result_buf, (size_t)(copy_len * es));
        }
    }
    free(snapshot);
    free(tmp_buf);
    if (threw) {
        js_rethrow();
    }
}
