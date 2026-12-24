#include "runtime.h"

#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

typedef struct JSEventListener {
    void *fn_ptr;
    void *env_ptr;
    uint8_t once;
} JSEventListener;

typedef struct JSEventEntry {
    char *name;
    JSEventListener *listeners;
    int64_t len;
    int64_t cap;
    JSPromise **waiters;
    int64_t waiter_len;
    int64_t waiter_cap;
} JSEventEntry;

struct JSEventEmitter {
    JSEventEntry *entries;
    int64_t len;
    int64_t cap;
    int32_t max_listeners;
};

static int32_t js_ee_default_max = 10;

static JSEventEntry *find_entry(JSEventEmitter *ee, const char *event) {
    if (!ee || !event) return NULL;
    for (int64_t i = 0; i < ee->len; i++) {
        if (strcmp(ee->entries[i].name, event) == 0) return &ee->entries[i];
    }
    return NULL;
}

static JSEventEntry *get_or_create_entry(JSEventEmitter *ee, const char *event) {
    JSEventEntry *e = find_entry(ee, event);
    if (e) return e;
    if (ee->len == ee->cap) {
        int64_t new_cap = ee->cap > 0 ? ee->cap * 2 : 8;
        JSEventEntry *next = (JSEventEntry *)malloc((size_t)new_cap * sizeof(JSEventEntry));
        if (ee->len > 0) memcpy(next, ee->entries, (size_t)ee->len * sizeof(JSEventEntry));
        if (ee->entries) free(ee->entries);
        ee->entries = next;
        ee->cap = new_cap;
    }
    e = &ee->entries[ee->len++];
    e->name = js_str_dup_len(event, strlen(event));
    e->listeners = NULL;
    e->len = 0;
    e->cap = 0;
    e->waiters = NULL;
    e->waiter_len = 0;
    e->waiter_cap = 0;
    return e;
}

static void grow_listeners(JSEventEntry *e) {
    if (e->len < e->cap) return;
    int64_t new_cap = e->cap > 0 ? e->cap * 2 : 4;
    JSEventListener *next = (JSEventListener *)malloc((size_t)new_cap * sizeof(JSEventListener));
    if (e->len > 0) memcpy(next, e->listeners, (size_t)e->len * sizeof(JSEventListener));
    if (e->listeners) free(e->listeners);
    e->listeners = next;
    e->cap = new_cap;
}

JSEventEmitter *js_ee_new(void) {
    JSEventEmitter *ee = (JSEventEmitter *)js_alloc((int64_t)sizeof(JSEventEmitter));
    ee->entries = NULL;
    ee->len = 0;
    ee->cap = 0;
    ee->max_listeners = js_ee_default_max;
    return ee;
}

void js_ee_add(JSEventEmitter *ee, const char *event, void *fn_ptr, void *env_ptr, uint8_t once, uint8_t prepend) {
    if (!ee || !event || !fn_ptr) return;
    JSEventEntry *e = get_or_create_entry(ee, event);
    grow_listeners(e);
    if (prepend && e->len > 0) {
        memmove(e->listeners + 1, e->listeners, (size_t)e->len * sizeof(JSEventListener));
        e->listeners[0].fn_ptr = fn_ptr;
        e->listeners[0].env_ptr = env_ptr;
        e->listeners[0].once = once;
    } else {
        e->listeners[e->len].fn_ptr = fn_ptr;
        e->listeners[e->len].env_ptr = env_ptr;
        e->listeners[e->len].once = once;
    }
    e->len++;
}

void js_ee_remove(JSEventEmitter *ee, const char *event, void *fn_ptr, void *env_ptr) {
    JSEventEntry *e = find_entry(ee, event);
    if (!e || e->len == 0) return;
    for (int64_t i = e->len - 1; i >= 0; i--) {
        if (e->listeners[i].fn_ptr == fn_ptr && e->listeners[i].env_ptr == env_ptr) {
            if (i + 1 < e->len) {
                memmove(e->listeners + i, e->listeners + i + 1, (size_t)(e->len - i - 1) * sizeof(JSEventListener));
            }
            e->len--;
            return;
        }
    }
}

void js_ee_remove_all(JSEventEmitter *ee, const char *event) {
    if (!ee) return;
    if (!event) {
        for (int64_t i = 0; i < ee->len; i++) ee->entries[i].len = 0;
        return;
    }
    JSEventEntry *e = find_entry(ee, event);
    if (e) e->len = 0;
}

double js_ee_listener_count(JSEventEmitter *ee, const char *event) {
    JSEventEntry *e = find_entry(ee, event);
    return e ? (double)e->len : 0.0;
}

JSArray *js_ee_event_names(JSEventEmitter *ee) {
    JSArray *arr = js_array_new((int64_t)sizeof(char *), 8);
    if (!ee) return arr;
    for (int64_t i = 0; i < ee->len; i++) {
        if (ee->entries[i].len > 0) {
            char **slot = (char **)js_array_push_slot(arr);
            *slot = ee->entries[i].name;
        }
    }
    return arr;
}

void js_ee_set_max_listeners(JSEventEmitter *ee, int32_t n) {
    if (ee) ee->max_listeners = n;
}

double js_ee_get_max_listeners(JSEventEmitter *ee) {
    return ee ? (double)ee->max_listeners : (double)js_ee_default_max;
}

JSPromise *js_ee_once_promise(JSEventEmitter *ee, const char *event, int64_t val_size) {
    JSPromise *p = js_promise_new(val_size > 0 ? val_size : 8);
    if (!ee || !event) return p;
    JSEventEntry *e = get_or_create_entry(ee, event);
    if (e->waiter_len == e->waiter_cap) {
        int64_t new_cap = e->waiter_cap > 0 ? e->waiter_cap * 2 : 4;
        JSPromise **next = (JSPromise **)malloc((size_t)new_cap * sizeof(JSPromise *));
        if (e->waiter_len > 0) memcpy(next, e->waiters, (size_t)e->waiter_len * sizeof(JSPromise *));
        if (e->waiters) free(e->waiters);
        e->waiters = next;
        e->waiter_cap = new_cap;
    }
    e->waiters[e->waiter_len++] = p;
    return p;
}

typedef struct {
    JSPromise **wsnap;
    int64_t count;
    const void *payload;
    int64_t payload_size;
} JSWaiterEmitCtx;

static void js_ee_emit_waiters_body(void *raw) {
    JSWaiterEmitCtx *ctx = (JSWaiterEmitCtx *)raw;
    for (int64_t i = 0; i < ctx->count; i++) {
        void *slot = js_promise_fulfill_slot(ctx->wsnap[i]);
        if (ctx->payload && ctx->payload_size > 0 && slot) {
            memcpy(slot, ctx->payload, (size_t)ctx->payload_size);
        }
        js_promise_notify_fulfilled(ctx->wsnap[i]);
    }
}

typedef struct {
    JSEventListener *snap;
    int64_t count;
    const void *payload;
    JSEventInvokeFn invoke;
} JSEmitCtx;

static void js_ee_emit_body(void *raw) {
    JSEmitCtx *ctx = (JSEmitCtx *)raw;
    for (int64_t i = 0; i < ctx->count; i++) {
        ctx->invoke(ctx->snap[i].fn_ptr, ctx->snap[i].env_ptr, ctx->payload);
    }
}

bool js_ee_emit(
    JSEventEmitter *ee,
    const char *event,
    const void *payload,
    int64_t payload_size,
    JSEventInvokeFn invoke
) {
    JSEventEntry *e = find_entry(ee, event);
    if (!e) return false;
    bool had_any = (e->len > 0 || e->waiter_len > 0);
    if (!had_any) return false;

    // Fulfill any `once(emitter, event)` promise waiters
    if (e->waiter_len > 0) {
        int64_t wn = e->waiter_len;
        JSPromise **wsnap = (JSPromise **)malloc((size_t)wn * sizeof(JSPromise *));
        memcpy(wsnap, e->waiters, (size_t)wn * sizeof(JSPromise *));
        e->waiter_len = 0;
        JSWaiterEmitCtx wctx = { wsnap, wn, payload, payload_size };
        bool wthrew = js_try_exec(js_ee_emit_waiters_body, &wctx);
        free(wsnap);
        if (wthrew) js_rethrow();
    }

    if (e->len == 0) return true;

    // Snapshot listeners and strip `once` entries before invoking (re-entrancy safe)
    int64_t n = e->len;
    JSEventListener *snap = (JSEventListener *)malloc((size_t)n * sizeof(JSEventListener));
    memcpy(snap, e->listeners, (size_t)n * sizeof(JSEventListener));
    int64_t w = 0;
    for (int64_t i = 0; i < n; i++) {
        if (!e->listeners[i].once) {
            e->listeners[w++] = e->listeners[i];
        }
    }
    e->len = w;

    JSEmitCtx ctx = { snap, n, payload, invoke };
    bool threw = js_try_exec(js_ee_emit_body, &ctx);
    free(snap);
    if (threw) js_rethrow();
    return true;
}
