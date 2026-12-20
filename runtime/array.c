#include "runtime.h"
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

int64_t js_to_index(double value) {
    return (int64_t)trunc(value);
}

JSArray *js_array_new(int64_t elem_size, int64_t initial_cap) {
    JSArray *arr = (JSArray *)js_alloc((int64_t)sizeof(JSArray));
    arr->elem_size = elem_size > 0 ? elem_size : 8;
    arr->length = 0;
    arr->capacity = initial_cap > 0 ? initial_cap : 4;
    arr->data = (uint8_t *)calloc(1, (size_t)(arr->capacity * arr->elem_size));
    if (arr->data == NULL) {
        fputs("Fatal: out of memory in js_array_new\n", stderr);
        exit(1);
    }
    return arr;
}

JSArray *js_array_new_sized(int64_t elem_size, int64_t length) {
    if (length < 0) {
        fputs("RangeError: Invalid array length\n", stderr);
        exit(1);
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
    fprintf(stderr, "RangeError: array index %lld out of bounds (length %lld)\n",
            (long long)index, (long long)length);
    exit(1);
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
        uint8_t *new_data = (uint8_t *)realloc(arr->data, (size_t)(new_cap * arr->elem_size));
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
        fputs("RangeError: cannot pop from empty array\n", stderr);
        exit(1);
    }
    arr->length--;
    return arr->data + (arr->length * arr->elem_size);
}

void *js_array_shift_slot(JSArray *arr) {
    if (arr->length <= 0) {
        fputs("RangeError: cannot shift from empty array\n", stderr);
        exit(1);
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
        uint8_t *new_data = (uint8_t *)realloc(arr->data, (size_t)(new_cap * arr->elem_size));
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
    uint8_t *tmp = (uint8_t *)malloc((size_t)arr->elem_size);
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
    free(tmp);
    return arr;
}

JSArray *js_array_slice(JSArray *arr, double start_d, uint8_t has_end, double end_d) {
    int64_t len = arr->length;
    int64_t start = (int64_t)trunc(start_d);
    int64_t end = (has_end & 1) ? (int64_t)trunc(end_d) : len;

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
