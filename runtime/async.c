#ifndef _WIN32
#define _POSIX_C_SOURCE 200809L
#endif
#include "runtime.h"
#include <math.h>
#include <setjmp.h>
#include <stdio.h>
#include <stdlib.h>
#include <time.h>
#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#else
#include <unistd.h>
#endif

// ==================== Exceptions (setjmp / longjmp stack) ====================

typedef struct JSTryFrame {
    jmp_buf buf;
    struct JSTryFrame *prev;
} JSTryFrame;

static JSTryFrame *js_try_top = NULL;
static JSError *js_current_error = NULL;

JSError *js_error_new_named(const char *name, const char *message) {
    JSError *err = (JSError *)js_alloc((int64_t)sizeof(JSError));
    err->message = message != NULL ? message : "";
    err->name = name != NULL ? name : "Error";
    return err;
}

JSError *js_error_new(const char *message) {
    return js_error_new_named("Error", message);
}

void js_throw(JSError *err) {
    js_current_error = err != NULL ? err : js_error_new("Error");
    if (js_try_top == NULL) {
        fprintf(stderr, "%s: %s\n", js_current_error->name, js_current_error->message);
        exit(1);
    }
    longjmp(js_try_top->buf, 1);
}

void js_rethrow(void) {
    js_throw(js_current_error);
}

JSError *js_get_exception(void) {
    return js_current_error;
}

bool js_try_exec(JSTryBodyFn body_fn, void *env) {
    JSTryFrame frame;
    frame.prev = js_try_top;
    js_try_top = &frame;
    if (setjmp(frame.buf) == 0) {
        body_fn(env);
        js_try_top = frame.prev;
        return false;
    } else {
        js_try_top = frame.prev;
        return true;
    }
}

// ==================== Event Loop, Timers & Promises ====================

static uint64_t js_now_ms(void) {
#ifdef _WIN32
    return (uint64_t)GetTickCount64();
#else
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (uint64_t)ts.tv_sec * 1000ULL + (uint64_t)(ts.tv_nsec / 1000000ULL);
#endif
}

static void js_sleep_ms(uint64_t ms) {
    if (ms == 0) return;
#ifdef _WIN32
    Sleep((DWORD)ms);
#else
    struct timespec req;
    req.tv_sec = (time_t)(ms / 1000ULL);
    req.tv_nsec = (long)((ms % 1000ULL) * 1000000ULL);
    nanosleep(&req, NULL);
#endif
}

typedef struct {
    JSTryBodyFn fn;
    void *env;
    JSPromise *reject_target;
} JSMicrotask;

static JSMicrotask *js_microtasks = NULL;
static size_t js_micro_head = 0;
static size_t js_micro_tail = 0;
static size_t js_micro_cap = 0;

static void js_enqueue_microtask(JSTryBodyFn fn, void *env, JSPromise *reject_target) {
    if (js_micro_tail >= js_micro_cap) {
        if (js_micro_head > 0 && js_micro_head == js_micro_tail) {
            js_micro_head = 0;
            js_micro_tail = 0;
        } else {
            size_t new_cap = js_micro_cap > 0 ? js_micro_cap * 2 : 32;
            JSMicrotask *next = (JSMicrotask *)realloc(js_microtasks, new_cap * sizeof(JSMicrotask));
            if (next == NULL) {
                fputs("Fatal: out of memory in js_enqueue_microtask\n", stderr);
                exit(1);
            }
            js_microtasks = next;
            js_micro_cap = new_cap;
        }
    }
    js_microtasks[js_micro_tail].fn = fn;
    js_microtasks[js_micro_tail].env = env;
    js_microtasks[js_micro_tail].reject_target = reject_target;
    js_micro_tail++;
}

typedef struct {
    int64_t id;
    uint64_t due_ms;
    bool active;
    JSTryBodyFn fn;
    void *env;
} JSTimer;

static JSTimer *js_timers = NULL;
static size_t js_timer_count = 0;
static size_t js_timer_cap = 0;
static int64_t js_next_timer_id = 1;

static void js_timers_trim(void) {
    while (js_timer_count > 0 && !js_timers[js_timer_count - 1].active) {
        js_timer_count--;
    }
}

double js_set_timeout(JSTryBodyFn fn, void *env, double delay_d) {
    uint64_t delay = 0ULL;
    if (isfinite(delay_d) && delay_d > 0.0) {
        delay = (uint64_t)js_to_clamped_index(delay_d, 0, 9007199254740991LL);
    }
    size_t slot = js_timer_count;
    for (size_t i = 0; i < js_timer_count; i++) {
        if (!js_timers[i].active) {
            slot = i;
            break;
        }
    }
    if (slot == js_timer_count) {
        if (js_timer_count >= js_timer_cap) {
            size_t new_cap = js_timer_cap > 0 ? js_timer_cap * 2 : 16;
            JSTimer *next = (JSTimer *)realloc(js_timers, new_cap * sizeof(JSTimer));
            if (next == NULL) {
                fputs("Fatal: out of memory in js_set_timeout\n", stderr);
                exit(1);
            }
            js_timers = next;
            js_timer_cap = new_cap;
        }
        js_timer_count++;
    }
    int64_t id = js_next_timer_id++;
    js_timers[slot].id = id;
    js_timers[slot].due_ms = js_now_ms() + delay;
    js_timers[slot].active = true;
    js_timers[slot].fn = fn;
    js_timers[slot].env = env;
    return (double)id;
}

void js_clear_timeout(double id_d) {
    int64_t id = js_to_clamped_index(id_d, -1, INT64_MAX - 1);
    for (size_t i = 0; i < js_timer_count; i++) {
        if (js_timers[i].active && js_timers[i].id == id) {
            js_timers[i].active = false;
            js_timers_trim();
            return;
        }
    }
}

typedef struct JSReaction {
    JSTryBodyFn fn;
    void *env;
    JSPromise *reject_target;
    struct JSReaction *next;
} JSReaction;

struct JSPromise {
    int32_t state; // 0 = pending, 1 = fulfilled, 2 = rejected
    int64_t val_size;
    uint8_t *value;
    JSError *reason;
    JSReaction *reactions_head;
    JSReaction *reactions_tail;
};

JSPromise *js_promise_new(int64_t val_size) {
    JSPromise *p = (JSPromise *)js_alloc((int64_t)sizeof(JSPromise));
    p->state = 0;
    p->val_size = val_size;
    p->value = val_size > 0 ? (uint8_t *)js_alloc(val_size) : NULL;
    p->reason = NULL;
    p->reactions_head = NULL;
    p->reactions_tail = NULL;
    return p;
}

static void js_promise_flush_reactions(JSPromise *p) {
    JSReaction *r = p->reactions_head;
    p->reactions_head = NULL;
    p->reactions_tail = NULL;
    while (r != NULL) {
        js_enqueue_microtask(r->fn, r->env, r->reject_target);
        r = r->next;
    }
}

void *js_promise_fulfill_slot(JSPromise *p) { return (void *)p->value; }

void js_promise_notify_fulfilled(JSPromise *p) {
    if (p->state != 0) return;
    p->state = 1;
    js_promise_flush_reactions(p);
}

void js_promise_reject(JSPromise *p, JSError *err) {
    if (p->state != 0) return;
    p->state = 2;
    p->reason = err != NULL ? err : js_error_new("Promise rejected");
    js_promise_flush_reactions(p);
}

int32_t js_promise_state(JSPromise *p) { return p->state; }
void *js_promise_value_ptr(JSPromise *p) { return (void *)p->value; }
JSError *js_promise_reason(JSPromise *p) { return p->reason; }

void js_promise_add_reaction(JSPromise *p, JSTryBodyFn fn, void *env, JSPromise *reject_target) {
    if (p->state != 0) {
        js_enqueue_microtask(fn, env, reject_target);
        return;
    }
    JSReaction *r = (JSReaction *)js_alloc((int64_t)sizeof(JSReaction));
    r->fn = fn;
    r->env = env;
    r->reject_target = reject_target;
    r->next = NULL;
    if (p->reactions_tail == NULL) {
        p->reactions_head = r;
        p->reactions_tail = r;
    } else {
        p->reactions_tail->next = r;
        p->reactions_tail = r;
    }
}

static void js_drain_microtasks(void) {
    while (js_micro_head < js_micro_tail) {
        JSMicrotask task = js_microtasks[js_micro_head++];
        if (task.reject_target != NULL) {
            if (js_try_exec(task.fn, task.env)) {
                js_promise_reject(task.reject_target, js_get_exception());
            }
        } else {
            task.fn(task.env);
        }
    }
    js_micro_head = 0;
    js_micro_tail = 0;
}

static bool js_event_loop_step(void) {
    if (js_micro_head < js_micro_tail) {
        js_drain_microtasks();
        return true;
    }

    size_t best_idx = (size_t)-1;
    uint64_t best_due = UINT64_MAX;
    for (size_t i = 0; i < js_timer_count; i++) {
        if (js_timers[i].active && js_timers[i].due_ms < best_due) {
            best_due = js_timers[i].due_ms;
            best_idx = i;
        }
    }

    if (best_idx == (size_t)-1) {
        return false;
    }

    uint64_t now = js_now_ms();
    if (best_due > now) {
        js_sleep_ms(best_due - now);
    }

    js_timers[best_idx].active = false;
    JSTryBodyFn fn = js_timers[best_idx].fn;
    void *env = js_timers[best_idx].env;
    js_timers_trim();
    fn(env);
    js_drain_microtasks();
    return true;
}

void js_event_loop_run(void) {
    while (js_event_loop_step()) {
        // drain all microtasks and timers
    }
}

void *js_promise_await(JSPromise *p) {
    while (p->state == 0) {
        if (!js_event_loop_step()) {
            fputs("Error: deadlocked await on a Promise that never settles\n", stderr);
            exit(1);
        }
    }
    if (p->state == 2) {
        js_throw(p->reason);
    }
    return (void *)p->value;
}
