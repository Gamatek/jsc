#include "runtime.h"

#include <ctype.h>
#include <errno.h>
#include <limits.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef struct JSBigInt {
    int8_t sign;      // 0 for zero, +1 for positive, -1 for negative
    size_t len;       // number of significant 32-bit limbs
    uint32_t *limbs;  // little-endian base 2^32
} JSBigInt;

static void *bi_xmalloc(size_t n) {
    void *p = malloc(n > 0 ? n : 1);
    if (!p) {
        fprintf(stderr, "Fatal error: out of memory in BigInt\n");
        exit(1);
    }
    return p;
}

static JSBigInt *bi_alloc(size_t len) {
    JSBigInt *bi = (JSBigInt *)js_alloc(sizeof(JSBigInt));
    bi->sign = 0;
    bi->len = len;
    bi->limbs = len > 0 ? (uint32_t *)js_alloc(len * sizeof(uint32_t)) : NULL;
    return bi;
}

static JSBigInt *bi_zero(void) {
    return bi_alloc(0);
}

static JSBigInt *bi_normalize(JSBigInt *bi, int8_t sign) {
    while (bi->len > 0 && bi->limbs[bi->len - 1] == 0) {
        bi->len--;
    }
    bi->sign = bi->len == 0 ? 0 : sign;
    return bi;
}

static JSBigInt *bi_clone(const JSBigInt *a) {
    JSBigInt *r = bi_alloc(a->len);
    r->sign = a->sign;
    if (a->len > 0) memcpy(r->limbs, a->limbs, a->len * sizeof(uint32_t));
    return r;
}

static JSBigInt *bi_from_u64(uint64_t v, int8_t sign) {
    if (v == 0) return bi_zero();
    if (v <= UINT32_MAX) {
        JSBigInt *r = bi_alloc(1);
        r->limbs[0] = (uint32_t)v;
        return bi_normalize(r, sign);
    }
    JSBigInt *r = bi_alloc(2);
    r->limbs[0] = (uint32_t)(v & 0xFFFFFFFFULL);
    r->limbs[1] = (uint32_t)(v >> 32);
    return bi_normalize(r, sign);
}

static int bi_cmp_abs(const JSBigInt *a, const JSBigInt *b) {
    if (a->len != b->len) return a->len < b->len ? -1 : 1;
    for (size_t i = a->len; i > 0; i--) {
        uint32_t la = a->limbs[i - 1];
        uint32_t lb = b->limbs[i - 1];
        if (la != lb) return la < lb ? -1 : 1;
    }
    return 0;
}

static JSBigInt *bi_add_abs(const JSBigInt *a, const JSBigInt *b) {
    size_t n = a->len > b->len ? a->len : b->len;
    JSBigInt *r = bi_alloc(n + 1);
    uint64_t carry = 0;
    for (size_t i = 0; i < n; i++) {
        uint64_t sum = carry;
        if (i < a->len) sum += a->limbs[i];
        if (i < b->len) sum += b->limbs[i];
        r->limbs[i] = (uint32_t)sum;
        carry = sum >> 32;
    }
    r->limbs[n] = (uint32_t)carry;
    return bi_normalize(r, 1);
}

// Requires |a| >= |b|
static JSBigInt *bi_sub_abs(const JSBigInt *a, const JSBigInt *b) {
    JSBigInt *r = bi_alloc(a->len);
    int64_t borrow = 0;
    for (size_t i = 0; i < a->len; i++) {
        int64_t diff = (int64_t)a->limbs[i] - borrow;
        if (i < b->len) diff -= (int64_t)b->limbs[i];
        if (diff < 0) {
            diff += (1LL << 32);
            borrow = 1;
        } else {
            borrow = 0;
        }
        r->limbs[i] = (uint32_t)diff;
    }
    return bi_normalize(r, 1);
}

static JSBigInt *bi_mul_abs(const JSBigInt *a, const JSBigInt *b) {
    if (a->len == 0 || b->len == 0) return bi_zero();
    JSBigInt *r = bi_alloc(a->len + b->len);
    for (size_t i = 0; i < a->len; i++) {
        uint64_t carry = 0;
        uint64_t ai = a->limbs[i];
        for (size_t j = 0; j < b->len; j++) {
            uint64_t prod = ai * (uint64_t)b->limbs[j] + (uint64_t)r->limbs[i + j] + carry;
            r->limbs[i + j] = (uint32_t)prod;
            carry = prod >> 32;
        }
        r->limbs[i + b->len] = (uint32_t)carry;
    }
    return bi_normalize(r, 1);
}

static uint32_t bi_get_bit(const JSBigInt *a, size_t bit) {
    size_t wi = bit / 32;
    if (wi >= a->len) return 0;
    return (a->limbs[wi] >> (bit % 32)) & 1U;
}

static size_t bi_bit_length(const JSBigInt *a) {
    if (a->len == 0) return 0;
    uint32_t top = a->limbs[a->len - 1];
    return (a->len - 1) * 32 + (32 - (size_t)__builtin_clz(top));
}

// Shift left by small amount s (0 < s < 32)
static JSBigInt *bi_shl_bits(const JSBigInt *a, size_t shift) {
    if (a->sign == 0 || shift == 0) return bi_clone(a);
    size_t word_shift = shift / 32;
    size_t bit_shift = shift % 32;
    JSBigInt *r = bi_alloc(a->len + word_shift + (bit_shift ? 1 : 0));
    if (bit_shift == 0) {
        memcpy(r->limbs + word_shift, a->limbs, a->len * sizeof(uint32_t));
    } else {
        uint64_t carry = 0;
        for (size_t i = 0; i < a->len; i++) {
            uint64_t v = ((uint64_t)a->limbs[i] << bit_shift) | carry;
            r->limbs[i + word_shift] = (uint32_t)v;
            carry = v >> 32;
        }
        r->limbs[a->len + word_shift] = (uint32_t)carry;
    }
    return bi_normalize(r, a->sign);
}

static JSBigInt *bi_shr_abs(const JSBigInt *a, size_t shift) {
    if (a->len == 0) return bi_zero();
    size_t word_shift = shift / 32;
    size_t bit_shift = shift % 32;
    if (word_shift >= a->len) return bi_zero();
    size_t n = a->len - word_shift;
    JSBigInt *r = bi_alloc(n);
    if (bit_shift == 0) {
        memcpy(r->limbs, a->limbs + word_shift, n * sizeof(uint32_t));
    } else {
        for (size_t i = 0; i < n; i++) {
            uint32_t lo = a->limbs[i + word_shift] >> bit_shift;
            uint32_t hi = (i + word_shift + 1 < a->len) ? (a->limbs[i + word_shift + 1] << (32 - bit_shift)) : 0;
            r->limbs[i] = lo | hi;
        }
    }
    return bi_normalize(r, 1);
}

static void bi_divmod_abs(const JSBigInt *a, const JSBigInt *b, JSBigInt **out_q, JSBigInt **out_r) {
    int cmp = bi_cmp_abs(a, b);
    if (cmp < 0) {
        if (out_q) *out_q = bi_zero();
        if (out_r) *out_r = bi_clone(a);
        return;
    }
    if (cmp == 0) {
        if (out_q) *out_q = bi_from_u64(1, 1);
        if (out_r) *out_r = bi_zero();
        return;
    }
    // Single-limb fast path
    if (b->len == 1) {
        uint64_t div = b->limbs[0];
        JSBigInt *q = bi_alloc(a->len);
        uint64_t rem = 0;
        for (size_t i = a->len; i > 0; i--) {
            uint64_t cur = (rem << 32) | a->limbs[i - 1];
            q->limbs[i - 1] = (uint32_t)(cur / div);
            rem = cur % div;
        }
        if (out_q) *out_q = bi_normalize(q, 1);
        if (out_r) *out_r = bi_from_u64(rem, 1);
        return;
    }
    // Binary long division on magnitude (correct for arbitrary limb counts)
    size_t nbits = bi_bit_length(a);
    JSBigInt *q = bi_alloc(a->len);
    JSBigInt *rem = bi_zero();
    for (size_t i = nbits; i > 0; i--) {
        size_t bit = i - 1;
        // rem = (rem << 1) | bit_i(a)
        JSBigInt *shifted = bi_shl_bits(rem, 1);
        if (bi_get_bit(a, bit)) {
            if (shifted->len == 0) {
                shifted = bi_from_u64(1, 1);
            } else {
                shifted->limbs[0] |= 1U;
            }
        }
        rem = bi_normalize(shifted, 1);
        if (bi_cmp_abs(rem, b) >= 0) {
            rem = bi_sub_abs(rem, b);
            q->limbs[bit / 32] |= (1U << (bit % 32));
        }
    }
    if (out_q) *out_q = bi_normalize(q, 1);
    if (out_r) *out_r = bi_normalize(rem, 1);
}

static JSBigInt *bi_add_u32_abs(const JSBigInt *a, uint32_t v) {
    JSBigInt *r = bi_alloc(a->len + 1);
    uint64_t carry = v;
    for (size_t i = 0; i < a->len; i++) {
        uint64_t sum = (uint64_t)a->limbs[i] + carry;
        r->limbs[i] = (uint32_t)sum;
        carry = sum >> 32;
    }
    r->limbs[a->len] = (uint32_t)carry;
    return bi_normalize(r, 1);
}

static JSBigInt *bi_mul_u32_add_u32(const JSBigInt *a, uint32_t mul, uint32_t add) {
    if (a->len == 0 && add == 0) return bi_zero();
    JSBigInt *r = bi_alloc(a->len + 1);
    uint64_t carry = add;
    for (size_t i = 0; i < a->len; i++) {
        uint64_t prod = (uint64_t)a->limbs[i] * (uint64_t)mul + carry;
        r->limbs[i] = (uint32_t)prod;
        carry = prod >> 32;
    }
    r->limbs[a->len] = (uint32_t)carry;
    return bi_normalize(r, 1);
}

static int digit_val(char c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
}

// --- Two's complement helpers for negative BigInt bitwise ops ---
static uint32_t bi_next_twos_limb(const JSBigInt *a, size_t i, uint32_t *borrow) {
    uint32_t raw = i < a->len ? a->limbs[i] : 0U;
    if (a->sign >= 0) return raw;
    uint32_t sub;
    if (raw >= *borrow) {
        sub = raw - *borrow;
        *borrow = 0;
    } else {
        sub = (uint32_t)((1ULL << 32) + raw - *borrow);
        *borrow = 1;
    }
    return ~sub;
}

static JSBigInt *bi_from_twos_limbs(const uint32_t *limbs, size_t n, int neg) {
    JSBigInt *r = bi_alloc(n + (neg ? 1 : 0));
    if (!neg) {
        memcpy(r->limbs, limbs, n * sizeof(uint32_t));
        return bi_normalize(r, 1);
    }
    // Convert negative two's complement back to sign-magnitude: (~x) + 1
    uint64_t carry = 1;
    for (size_t i = 0; i < n; i++) {
        uint64_t sum = (uint64_t)(~limbs[i]) + carry;
        r->limbs[i] = (uint32_t)sum;
        carry = sum >> 32;
    }
    r->limbs[n] = (uint32_t)carry;
    return bi_normalize(r, -1);
}

// --- Public API ---

JSBigInt *js_bigint_from_str(const char *str) {
    if (str == NULL) js_throw(js_error_new_named("SyntaxError", "Cannot convert null to a BigInt"));
    const char *p = str;
    while (*p && isspace((unsigned char)*p)) p++;
    if (*p == '\0') return bi_zero();

    int8_t sign = 1;
    if (*p == '-') { sign = -1; p++; }
    else if (*p == '+') { p++; }

    uint32_t base = 10;
    if (p[0] == '0' && (p[1] == 'x' || p[1] == 'X')) { base = 16; p += 2; }
    else if (p[0] == '0' && (p[1] == 'b' || p[1] == 'B')) { base = 2; p += 2; }
    else if (p[0] == '0' && (p[1] == 'o' || p[1] == 'O')) { base = 8; p += 2; }

    const char *start = p;
    JSBigInt *acc = bi_zero();
    while (*p && !isspace((unsigned char)*p)) {
        int d = digit_val(*p);
        if (d < 0 || (uint32_t)d >= base) {
            js_throw(js_error_new_named("SyntaxError", "Cannot convert string to a BigInt"));
        }
        acc = bi_mul_u32_add_u32(acc, base, (uint32_t)d);
        p++;
    }
    if (p == start) {
        js_throw(js_error_new_named("SyntaxError", "Cannot convert string to a BigInt"));
    }
    while (*p && isspace((unsigned char)*p)) p++;
    if (*p != '\0') {
        js_throw(js_error_new_named("SyntaxError", "Cannot convert string to a BigInt"));
    }
    return bi_normalize(acc, sign);
}

JSBigInt *js_bigint_from_double(double d) {
    if (isnan(d) || isinf(d) || floor(d) != d) {
        js_throw(js_error_new_named("RangeError", "The number cannot be converted to a BigInt because it is not an integer"));
    }
    if (d == 0.0) return bi_zero();
    int8_t sign = d < 0.0 ? -1 : 1;
    double abs_d = fabs(d);
    if (abs_d < 9007199254740992.0) { // < 2^53
        return bi_from_u64((uint64_t)abs_d, sign);
    }
    char buf[512];
    snprintf(buf, sizeof(buf), "%.0f", abs_d);
    JSBigInt *bi = js_bigint_from_str(buf);
    return bi_normalize(bi, sign);
}

JSBigInt *js_bigint_from_bool(uint8_t b) {
    return b ? bi_from_u64(1, 1) : bi_zero();
}

char *js_bigint_to_string(const JSBigInt *a) {
    if (a == NULL || a->sign == 0 || a->len == 0) {
        return js_str_dup_len("0", 1);
    }
    // 10^9 fits comfortably in uint32_t
    const uint32_t chunk_base = 1000000000U;
    size_t max_chunks = a->len * 2 + 2;
    uint32_t *chunks = (uint32_t *)bi_xmalloc(max_chunks * sizeof(uint32_t));
    size_t nchunks = 0;

    JSBigInt *cur = bi_clone(a);
    cur->sign = 1;
    while (cur->len > 0) {
        uint64_t rem = 0;
        for (size_t i = cur->len; i > 0; i--) {
            uint64_t v = (rem << 32) | cur->limbs[i - 1];
            cur->limbs[i - 1] = (uint32_t)(v / chunk_base);
            rem = v % chunk_base;
        }
        chunks[nchunks++] = (uint32_t)rem;
        while (cur->len > 0 && cur->limbs[cur->len - 1] == 0) cur->len--;
    }

    size_t cap = nchunks * 9 + 2;
    char *buf = (char *)js_alloc(cap);
    size_t pos = 0;
    if (a->sign < 0) buf[pos++] = '-';
    pos += (size_t)snprintf(buf + pos, cap - pos, "%u", chunks[nchunks - 1]);
    for (size_t i = nchunks - 1; i > 0; i--) {
        pos += (size_t)snprintf(buf + pos, cap - pos, "%09u", chunks[i - 1]);
    }
    buf[pos] = '\0';
    free(chunks);
    return buf;
}

void js_print_bigint(const JSBigInt *a) {
    char *s = js_bigint_to_string(a);
    js_print_string(s);
    js_print_string("n");
}

bool js_bigint_to_bool(const JSBigInt *a) {
    return a != NULL && a->sign != 0;
}

int32_t js_bigint_cmp(const JSBigInt *a, const JSBigInt *b) {
    int8_t sa = a ? a->sign : 0;
    int8_t sb = b ? b->sign : 0;
    if (sa != sb) return sa < sb ? -1 : 1;
    if (sa == 0) return 0;
    int c = bi_cmp_abs(a, b);
    return sa > 0 ? c : -c;
}

bool js_bigint_eq(const JSBigInt *a, const JSBigInt *b) {
    return js_bigint_cmp(a, b) == 0;
}

JSBigInt *js_bigint_neg(const JSBigInt *a) {
    if (a == NULL || a->sign == 0) return bi_zero();
    JSBigInt *r = bi_clone(a);
    r->sign = (int8_t)(-a->sign);
    return r;
}

JSBigInt *js_bigint_add(const JSBigInt *a, const JSBigInt *b) {
    if (a->sign == 0) return bi_clone(b);
    if (b->sign == 0) return bi_clone(a);
    if (a->sign == b->sign) {
        JSBigInt *r = bi_add_abs(a, b);
        return bi_normalize(r, a->sign);
    }
    int cmp = bi_cmp_abs(a, b);
    if (cmp == 0) return bi_zero();
    if (cmp > 0) {
        JSBigInt *r = bi_sub_abs(a, b);
        return bi_normalize(r, a->sign);
    }
    JSBigInt *r = bi_sub_abs(b, a);
    return bi_normalize(r, b->sign);
}

JSBigInt *js_bigint_sub(const JSBigInt *a, const JSBigInt *b) {
    return js_bigint_add(a, js_bigint_neg(b));
}

JSBigInt *js_bigint_mul(const JSBigInt *a, const JSBigInt *b) {
    if (a->sign == 0 || b->sign == 0) return bi_zero();
    JSBigInt *r = bi_mul_abs(a, b);
    return bi_normalize(r, (int8_t)(a->sign * b->sign));
}

JSBigInt *js_bigint_div(const JSBigInt *a, const JSBigInt *b) {
    if (b->sign == 0) {
        js_throw(js_error_new_named("RangeError", "Division by zero"));
    }
    if (a->sign == 0) return bi_zero();
    JSBigInt *q = NULL;
    bi_divmod_abs(a, b, &q, NULL);
    return bi_normalize(q, (int8_t)(a->sign * b->sign));
}

JSBigInt *js_bigint_mod(const JSBigInt *a, const JSBigInt *b) {
    if (b->sign == 0) {
        js_throw(js_error_new_named("RangeError", "Division by zero"));
    }
    if (a->sign == 0) return bi_zero();
    JSBigInt *r = NULL;
    bi_divmod_abs(a, b, NULL, &r);
    return bi_normalize(r, a->sign);
}

JSBigInt *js_bigint_pow(const JSBigInt *base, const JSBigInt *exp) {
    if (exp->sign < 0) {
        js_throw(js_error_new_named("RangeError", "Exponent must be positive"));
    }
    if (exp->sign == 0) return bi_from_u64(1, 1);
    if (base->sign == 0) return bi_zero();
    if (exp->len > 1) {
        js_throw(js_error_new_named("RangeError", "BigInt exponent too large"));
    }
    uint32_t e = exp->limbs[0];
    JSBigInt *result = bi_from_u64(1, 1);
    JSBigInt *cur = bi_clone(base);
    while (e > 0) {
        if (e & 1U) result = js_bigint_mul(result, cur);
        e >>= 1;
        if (e > 0) cur = js_bigint_mul(cur, cur);
    }
    return result;
}

JSBigInt *js_bigint_not(const JSBigInt *a) {
    // ~a === -(a + 1)
    return js_bigint_neg(js_bigint_add(a, bi_from_u64(1, 1)));
}

static JSBigInt *bi_bitwise_op(const JSBigInt *a, const JSBigInt *b, int op) {
    size_t n = (a->len > b->len ? a->len : b->len) + 1;
    uint32_t *out = (uint32_t *)bi_xmalloc(n * sizeof(uint32_t));
    uint32_t borrow_a = a->sign < 0 ? 1U : 0U;
    uint32_t borrow_b = b->sign < 0 ? 1U : 0U;
    for (size_t i = 0; i < n; i++) {
        uint32_t la = bi_next_twos_limb(a, i, &borrow_a);
        uint32_t lb = bi_next_twos_limb(b, i, &borrow_b);
        if (op == 0) out[i] = la & lb;
        else if (op == 1) out[i] = la | lb;
        else out[i] = la ^ lb;
    }
    int neg_a = a->sign < 0;
    int neg_b = b->sign < 0;
    int neg_r = op == 0 ? (neg_a && neg_b) : op == 1 ? (neg_a || neg_b) : (neg_a ^ neg_b);
    JSBigInt *r = bi_from_twos_limbs(out, n, neg_r);
    free(out);
    return r;
}

JSBigInt *js_bigint_and(const JSBigInt *a, const JSBigInt *b) { return bi_bitwise_op(a, b, 0); }
JSBigInt *js_bigint_or(const JSBigInt *a, const JSBigInt *b)  { return bi_bitwise_op(a, b, 1); }
JSBigInt *js_bigint_xor(const JSBigInt *a, const JSBigInt *b) { return bi_bitwise_op(a, b, 2); }

JSBigInt *js_bigint_shl(const JSBigInt *a, const JSBigInt *shift) {
    if (shift->sign == 0 || a->sign == 0) return bi_clone(a);
    if (shift->sign < 0) return js_bigint_shr(a, js_bigint_neg(shift));
    if (shift->len > 1 || shift->limbs[0] > 10000000U) {
        js_throw(js_error_new_named("RangeError", "BigInt shift amount too large"));
    }
    return bi_shl_bits(a, (size_t)shift->limbs[0]);
}

JSBigInt *js_bigint_shr(const JSBigInt *a, const JSBigInt *shift) {
    if (shift->sign == 0) return bi_clone(a);
    if (shift->sign < 0) return js_bigint_shl(a, js_bigint_neg(shift));
    if (shift->len > 1) return a->sign < 0 ? bi_from_u64(1, -1) : bi_zero();
    size_t s = (size_t)shift->limbs[0];
    if (a->sign >= 0) {
        return bi_normalize(bi_shr_abs(a, s), 1);
    }
    // Arithmetic right shift on negative: floor(a / 2^s) = -((( |a| - 1 ) >> s) + 1)
    JSBigInt *minus1 = bi_sub_abs(a, bi_from_u64(1, 1));
    JSBigInt *shifted = bi_shr_abs(minus1, s);
    JSBigInt *res = bi_add_u32_abs(shifted, 1);
    return bi_normalize(res, -1);
}
