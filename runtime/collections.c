#include "runtime.h"
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static uint64_t js_map_norm_key(int64_t key_kind, uint64_t raw) {
    if (key_kind == 0) {
        double d;
        memcpy(&d, &raw, 8);
        if (d == 0.0) {
            d = 0.0;
            memcpy(&raw, &d, 8);
        } else if (isnan(d)) {
            raw = 0x7ff8000000000000ULL;
        }
    } else if (key_kind == 2) {
        raw &= 1ULL;
    }
    return raw;
}

static uint64_t js_map_hash(int64_t key_kind, uint64_t key) {
    if (key_kind == 1) {
        const char *s = (const char *)(uintptr_t)key;
        if (s == NULL) s = "";
        uint64_t h = 14695981039346656037ULL;
        while (*s) {
            h ^= (unsigned char)(*s++);
            h *= 1099511628211ULL;
        }
        return h;
    }
    uint64_t x = key;
    x ^= x >> 33;
    x *= 0xff51afd7ed558ccdULL;
    x ^= x >> 33;
    x *= 0xc4ceb9fe1a85ec53ULL;
    x ^= x >> 33;
    return x;
}

static bool js_map_key_eq(int64_t key_kind, uint64_t a, uint64_t b) {
    if (key_kind == 1) {
        return js_string_eq((const char *)(uintptr_t)a, (const char *)(uintptr_t)b);
    }
    return a == b;
}

static void js_map_alloc_table(JSMap *m, int64_t cap) {
    m->capacity = cap;
    m->size = 0;
    m->used = 0;
    size_t keys_bytes = (size_t)cap * 8u;
    size_t vals_bytes = m->val_size > 0 ? (size_t)cap * (size_t)m->val_size : 0u;
    size_t states_bytes = (size_t)cap;
    uint8_t *raw = (uint8_t *)calloc(1, keys_bytes + vals_bytes + states_bytes);
    if (raw == NULL) {
        fputs("Fatal: out of memory in js_map_alloc_table\n", stderr);
        exit(1);
    }
    // Single contiguous allocation: keys (8-aligned), values (8-aligned), states (1-aligned)
    m->keys = (uint64_t *)raw;
    m->values = vals_bytes > 0 ? raw + keys_bytes : NULL;
    m->states = raw + keys_bytes + vals_bytes;
}

JSMap *js_map_new(int64_t key_kind, int64_t val_size) {
    JSMap *m = (JSMap *)js_alloc((int64_t)sizeof(JSMap));
    m->key_kind = key_kind;
    m->val_size = val_size;
    js_map_alloc_table(m, 16);
    return m;
}

static void js_map_rehash(JSMap *m, int64_t new_cap) {
    int64_t old_cap = m->capacity;
    uint8_t *old_states = m->states;
    uint64_t *old_keys = m->keys;
    uint8_t *old_values = m->values;

    js_map_alloc_table(m, new_cap);
    uint64_t mask = (uint64_t)(new_cap - 1);

    for (int64_t i = 0; i < old_cap; i++) {
        if (old_states[i] != 1) continue;
        uint64_t key = old_keys[i];
        uint64_t idx = js_map_hash(m->key_kind, key) & mask;
        while (m->states[idx] == 1) {
            idx = (idx + 1) & mask;
        }
        m->states[idx] = 1;
        m->keys[idx] = key;
        if (m->val_size > 0) {
            memcpy(m->values + (idx * (uint64_t)m->val_size),
                   old_values + ((uint64_t)i * (uint64_t)m->val_size),
                   (size_t)m->val_size);
        }
        m->size++;
        m->used++;
    }

    free(old_keys);
}

void *js_map_set_slot(JSMap *m, uint64_t raw_key) {
    if ((m->used + 1) * 10 >= m->capacity * 7) {
        // Purge tombstones in place when live occupancy is low
        int64_t new_cap = (m->size * 10 < m->capacity * 4) ? m->capacity : m->capacity * 2;
        js_map_rehash(m, new_cap);
    }
    uint64_t key = js_map_norm_key(m->key_kind, raw_key);
    uint64_t mask = (uint64_t)(m->capacity - 1);
    uint64_t idx = js_map_hash(m->key_kind, key) & mask;
    int64_t first_tomb = -1;

    while (true) {
        uint8_t st = m->states[idx];
        if (st == 0) {
            uint64_t target = first_tomb >= 0 ? (uint64_t)first_tomb : idx;
            if (m->states[target] == 0) m->used++;
            m->states[target] = 1;
            m->keys[target] = key;
            m->size++;
            return m->val_size > 0 ? (void *)(m->values + (target * (uint64_t)m->val_size)) : NULL;
        }
        if (st == 2) {
            if (first_tomb < 0) first_tomb = (int64_t)idx;
        } else if (js_map_key_eq(m->key_kind, m->keys[idx], key)) {
            return m->val_size > 0 ? (void *)(m->values + (idx * (uint64_t)m->val_size)) : NULL;
        }
        idx = (idx + 1) & mask;
    }
}

void *js_map_get_slot(JSMap *m, uint64_t raw_key) {
    uint64_t key = js_map_norm_key(m->key_kind, raw_key);
    uint64_t mask = (uint64_t)(m->capacity - 1);
    uint64_t idx = js_map_hash(m->key_kind, key) & mask;

    while (true) {
        uint8_t st = m->states[idx];
        if (st == 0) {
            js_throw(js_error_new("Map.get() called for missing key"));
        }
        if (st == 1 && js_map_key_eq(m->key_kind, m->keys[idx], key)) {
            return (void *)(m->values + (idx * (uint64_t)m->val_size));
        }
        idx = (idx + 1) & mask;
    }
}

bool js_map_has(JSMap *m, uint64_t raw_key) {
    uint64_t key = js_map_norm_key(m->key_kind, raw_key);
    uint64_t mask = (uint64_t)(m->capacity - 1);
    uint64_t idx = js_map_hash(m->key_kind, key) & mask;

    while (true) {
        uint8_t st = m->states[idx];
        if (st == 0) return false;
        if (st == 1 && js_map_key_eq(m->key_kind, m->keys[idx], key)) return true;
        idx = (idx + 1) & mask;
    }
}

bool js_map_delete(JSMap *m, uint64_t raw_key) {
    uint64_t key = js_map_norm_key(m->key_kind, raw_key);
    uint64_t mask = (uint64_t)(m->capacity - 1);
    uint64_t idx = js_map_hash(m->key_kind, key) & mask;

    while (true) {
        uint8_t st = m->states[idx];
        if (st == 0) return false;
        if (st == 1 && js_map_key_eq(m->key_kind, m->keys[idx], key)) {
            m->states[idx] = 2;
            m->size--;
            return true;
        }
        idx = (idx + 1) & mask;
    }
}

void js_map_clear(JSMap *m) {
    memset(m->states, 0, (size_t)m->capacity);
    m->size = 0;
    m->used = 0;
}

double js_map_size(JSMap *m) {
    return (double)m->size;
}
