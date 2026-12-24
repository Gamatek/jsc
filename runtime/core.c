#include "runtime.h"
#include <ctype.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#else
#include <unistd.h>
#endif

void js_init_console(void) {
#ifdef _WIN32
    SetConsoleOutputCP(CP_UTF8);
    HANDLE hOut = GetStdHandle(STD_OUTPUT_HANDLE);
    if (hOut != INVALID_HANDLE_VALUE) {
        DWORD mode = 0;
        if (GetConsoleMode(hOut, &mode)) {
            SetConsoleMode(hOut, mode | ENABLE_VIRTUAL_TERMINAL_PROCESSING);
        }
    }
#endif
}

// ==================== Memory ====================

#define JS_ARENA_BLOCK_SIZE (1024 * 1024)

uint8_t *js_arena_cur = NULL;
uint8_t *js_arena_end = NULL;

void *js_alloc_slow(int64_t size) {
    size_t n = (size_t)(size > 0 ? size : 1);
    size_t aligned = (n + 7u) & ~(size_t)7u;
    if (aligned > JS_ARENA_BLOCK_SIZE / 4) {
        void *ptr = calloc(1, n);
        if (ptr == NULL) {
            fputs("Fatal: out of memory in js_alloc\n", stderr);
            exit(1);
        }
        return ptr;
    }
    uint8_t *block = (uint8_t *)calloc(1, JS_ARENA_BLOCK_SIZE);
    if (block == NULL) {
        fputs("Fatal: out of memory in js_alloc\n", stderr);
        exit(1);
    }
    js_arena_cur = block + aligned;
    js_arena_end = block + JS_ARENA_BLOCK_SIZE;
    return (void *)block;
}

void *js_alloc(int64_t size) {
    size_t n = (size_t)(size > 0 ? size : 1);
    size_t aligned = (n + 7u) & ~(size_t)7u;
    if (js_arena_cur != NULL && (size_t)(js_arena_end - js_arena_cur) >= aligned) {
        void *ptr = (void *)js_arena_cur;
        js_arena_cur += aligned;
        return ptr;
    }
    return js_alloc_slow(size);
}

void *js_xmalloc(size_t size) {
    void *ptr = malloc(size > 0 ? size : 1);
    if (ptr == NULL) {
        fputs("Fatal: out of memory in js_xmalloc\n", stderr);
        exit(1);
    }
    return ptr;
}

void *js_xrealloc(void *ptr, size_t size) {
    void *next = realloc(ptr, size > 0 ? size : 1);
    if (next == NULL) {
        fputs("Fatal: out of memory in js_xrealloc\n", stderr);
        exit(1);
    }
    return next;
}

int js_hex_val(char c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
}

size_t js_i64_to_buf(int64_t val, char *buf) {
    if (val == 0) {
        buf[0] = '0';
        buf[1] = '\0';
        return 1;
    }
    char tmp[24];
    size_t pos = 0;
    bool neg = val < 0;
    uint64_t u = neg ? ((uint64_t)(-(val + 1)) + 1ULL) : (uint64_t)val;
    while (u > 0) {
        tmp[pos++] = (char)('0' + (u % 10ULL));
        u /= 10ULL;
    }
    size_t out_len = 0;
    if (neg) buf[out_len++] = '-';
    while (pos > 0) {
        buf[out_len++] = tmp[--pos];
    }
    buf[out_len] = '\0';
    return out_len;
}

// ==================== Console Output ====================

static bool js_use_stderr = false;

static FILE *js_out_stream(void) {
    return js_use_stderr ? stderr : stdout;
}

void js_set_stderr(uint8_t enabled) {
    js_use_stderr = (enabled & 1) != 0;
}

void js_print_number(double value) {
    FILE *out = js_out_stream();
    if (isnan(value)) {
        fputs("NaN", out);
        return;
    }
    if (isinf(value)) {
        fputs(value < 0 ? "-Infinity" : "Infinity", out);
        return;
    }
    if (value == 0.0) {
        fputs(signbit(value) ? "-0" : "0", out);
        return;
    }
    if (fabs(value) <= 9007199254740991.0 && trunc(value) == value) {
        char buf[32];
        size_t len = js_i64_to_buf((int64_t)value, buf);
        fwrite(buf, 1, len, out);
        return;
    }
    fprintf(out, "%.15g", value);
}

void js_print_bool(uint8_t value) {
    fputs((value & 1) ? "true" : "false", js_out_stream());
}

void js_print_string(const char *str) {
    if (str != NULL) {
        fputs(str, js_out_stream());
    }
}

void js_print_quoted_string(const char *str) {
    FILE *out = js_out_stream();
    fputc('\'', out);
    if (str != NULL) {
        fputs(str, out);
    }
    fputc('\'', out);
}

void js_print_space(void) {
    fputc(' ', js_out_stream());
}

void js_print_newline(void) {
    fputc('\n', js_out_stream());
}

// ==================== Type Conversions ====================

int64_t js_to_clamped_index(double value, int64_t min_val, int64_t max_val) {
    if (isnan(value) || value == 0.0) {
        return 0 < min_val ? min_val : (0 > max_val ? max_val : 0);
    }
    if (isinf(value)) {
        return value < 0.0 ? min_val : max_val;
    }
    double t = trunc(value);
    if (t <= (double)min_val) return min_val;
    if (t >= (double)max_val) return max_val;
    return (int64_t)t;
}

int32_t js_to_int32(double value) {
    if (value >= -4611686018427387904.0 && value <= 4611686018427387904.0) {
        return (int32_t)(int64_t)value;
    }
    if (!isfinite(value) || value == 0.0) {
        return 0;
    }
    double int_part = trunc(value);
    double mod = fmod(int_part, 4294967296.0);
    if (mod < 0.0) {
        mod += 4294967296.0;
    }
    uint32_t u = (uint32_t)mod;
    return (int32_t)u;
}

char *js_number_to_string(double value) {
    char buf[64];
    size_t len;
    if (isnan(value)) {
        memcpy(buf, "NaN", 4);
        len = 3;
    } else if (isinf(value)) {
        if (value < 0) {
            memcpy(buf, "-Infinity", 10);
            len = 9;
        } else {
            memcpy(buf, "Infinity", 9);
            len = 8;
        }
    } else if (value == 0.0) {
        buf[0] = '0';
        buf[1] = '\0';
        len = 1;
    } else if (fabs(value) <= 9007199254740991.0 && trunc(value) == value) {
        len = js_i64_to_buf((int64_t)value, buf);
    } else {
        len = (size_t)snprintf(buf, sizeof(buf), "%.15g", value);
    }

    char *out = (char *)js_alloc((int64_t)(len + 1));
    memcpy(out, buf, len + 1);
    return out;
}

const char *js_bool_to_string(uint8_t value) {
    return (value & 1) ? "true" : "false";
}

double js_string_to_number(const char *str) {
    if (str == NULL) return 0.0;
    while (*str == ' ' || *str == '\t' || *str == '\n' || *str == '\r' || *str == '\f' || *str == '\v') {
        str++;
    }
    if (*str == '\0') return 0.0;
    if (strcmp(str, "Infinity") == 0 || strcmp(str, "+Infinity") == 0) return INFINITY;
    if (strcmp(str, "-Infinity") == 0) return -INFINITY;

    if (str[0] == '0' && (str[1] == 'x' || str[1] == 'X' || str[1] == 'b' || str[1] == 'B' || str[1] == 'o' || str[1] == 'O')) {
        int base = (str[1] == 'x' || str[1] == 'X') ? 16 : ((str[1] == 'b' || str[1] == 'B') ? 2 : 8);
        const char *p = str + 2;
        if (*p == '\0') return NAN;
        double acc = 0.0;
        int digits = 0;
        while (*p != '\0') {
            unsigned char c = (unsigned char)*p;
            int d = -1;
            if (c >= '0' && c <= '9') d = c - '0';
            else if (c >= 'a' && c <= 'f') d = c - 'a' + 10;
            else if (c >= 'A' && c <= 'F') d = c - 'A' + 10;
            if (d < 0 || d >= base) break;
            acc = acc * (double)base + (double)d;
            digits++;
            p++;
        }
        while (*p == ' ' || *p == '\t' || *p == '\n' || *p == '\r' || *p == '\f' || *p == '\v') p++;
        return (digits > 0 && *p == '\0') ? acc : NAN;
    }

    char *end = NULL;
    double val = strtod(str, &end);
    while (*end == ' ' || *end == '\t' || *end == '\n' || *end == '\r' || *end == '\f' || *end == '\v') {
        end++;
    }
    if (*end != '\0') return NAN;
    return val;
}

bool js_string_to_bool(const char *str) {
    return str != NULL && str[0] != '\0';
}

char *js_json_number(double value) {
    if (!isfinite(value)) {
        return js_str_dup_len("null", 4);
    }
    return js_number_to_string(value);
}

// ==================== Math & Global Number Builtins ====================

double js_pow(double base, double exp) { return pow(base, exp); }
double js_math_abs(double x) { return fabs(x); }
double js_math_floor(double x) { return floor(x); }
double js_math_ceil(double x) { return ceil(x); }
double js_math_trunc(double x) { return trunc(x); }
double js_math_sqrt(double x) { return sqrt(x); }
double js_math_sin(double x) { return sin(x); }
double js_math_cos(double x) { return cos(x); }
double js_math_tan(double x) { return tan(x); }
double js_math_log(double x) { return log(x); }
double js_math_log2(double x) { return log2(x); }
double js_math_log10(double x) { return log10(x); }
double js_math_log1p(double x) { return log1p(x); }
double js_math_exp(double x) { return exp(x); }
double js_math_expm1(double x) { return expm1(x); }
double js_math_cbrt(double x) { return cbrt(x); }
double js_math_asin(double x) { return asin(x); }
double js_math_acos(double x) { return acos(x); }
double js_math_atan(double x) { return atan(x); }
double js_math_sinh(double x) { return sinh(x); }
double js_math_cosh(double x) { return cosh(x); }
double js_math_tanh(double x) { return tanh(x); }
double js_math_asinh(double x) { return asinh(x); }
double js_math_acosh(double x) { return acosh(x); }
double js_math_atanh(double x) { return atanh(x); }
double js_math_fround(double x) { return (double)(float)x; }
double js_math_clz32(double x) {
    uint32_t u = (uint32_t)js_to_int32(x);
    if (u == 0) return 32.0;
    return (double)__builtin_clz(u);
}
double js_math_atan2(double y, double x) { return atan2(y, x); }
double js_math_hypot(double a, double b) { return hypot(a, b); }
double js_math_imul(double a, double b) {
    uint32_t ua = (uint32_t)js_to_int32(a);
    uint32_t ub = (uint32_t)js_to_int32(b);
    return (double)(int32_t)(ua * ub);
}

double js_math_round(double x) {
    if (!isfinite(x) || x == 0.0) return x;
    return floor(x + 0.5);
}

double js_math_sign(double x) {
    if (isnan(x) || x == 0.0) return x;
    return x > 0.0 ? 1.0 : -1.0;
}

double js_math_min(double a, double b) {
    if (isnan(a) || isnan(b)) return NAN;
    return a < b ? a : b;
}

double js_math_max(double a, double b) {
    if (isnan(a) || isnan(b)) return NAN;
    return a > b ? a : b;
}

static uint64_t js_rng_state = 0;
static bool js_rng_seeded = false;

static void js_rng_seed(void) {
    uint64_t seed = 0x9e3779b97f4a7c15ULL;
#ifdef _WIN32
    LARGE_INTEGER pc;
    QueryPerformanceCounter(&pc);
    seed ^= (uint64_t)pc.QuadPart;
    seed ^= ((uint64_t)GetTickCount64() << 17);
    seed ^= ((uint64_t)GetCurrentProcessId() << 32);
#else
    FILE *ur = fopen("/dev/urandom", "rb");
    if (ur != NULL) {
        size_t got = fread(&seed, 1, sizeof(seed), ur);
        fclose(ur);
        if (got == sizeof(seed) && seed != 0) {
            js_rng_state = seed;
            js_rng_seeded = true;
            return;
        }
    }
    struct timespec ts;
    clock_gettime(CLOCK_REALTIME, &ts);
    seed ^= (uint64_t)ts.tv_nsec ^ ((uint64_t)ts.tv_sec << 32);
    seed ^= ((uint64_t)getpid() << 16);
#endif
    seed ^= (uintptr_t)&seed;
    // splitmix64 finalizer to ensure well-distributed nonzero state
    seed += 0x9e3779b97f4a7c15ULL;
    seed = (seed ^ (seed >> 30)) * 0xbf58476d1ce4e5b9ULL;
    seed = (seed ^ (seed >> 27)) * 0x94d049bb133111ebULL;
    seed = seed ^ (seed >> 31);
    js_rng_state = seed != 0 ? seed : 0x2545f4914f6cdd1dULL;
    js_rng_seeded = true;
}

double js_math_random(void) {
    if (!js_rng_seeded) {
        js_rng_seed();
    }
    // xorshift64* -> 53 bits of uniform precision in [0, 1)
    uint64_t x = js_rng_state;
    x ^= x >> 12;
    x ^= x << 25;
    x ^= x >> 27;
    js_rng_state = x;
    uint64_t r = x * 0x2545f4914f6cdd1dULL;
    return (double)(r >> 11) * (1.0 / 9007199254740992.0);
}

bool js_is_nan(double x) { return isnan(x) != 0; }
bool js_is_finite(double x) { return isfinite(x) != 0; }
bool js_is_integer(double x) { return isfinite(x) && trunc(x) == x; }

double js_parse_float(const char *str) {
    if (str == NULL) return NAN;
    while (*str && isspace((unsigned char)*str)) str++;
    if (*str == '\0') return NAN;
    if (strncmp(str, "Infinity", 8) == 0 || strncmp(str, "+Infinity", 9) == 0) return INFINITY;
    if (strncmp(str, "-Infinity", 9) == 0) return -INFINITY;
    char *end = NULL;
    double val = strtod(str, &end);
    if (end == str) return NAN;
    return val;
}

double js_parse_int(const char *str, uint8_t has_radix, double radix_d) {
    if (str == NULL) return NAN;
    while (*str && isspace((unsigned char)*str)) str++;
    if (*str == '\0') return NAN;

    int sign = 1;
    if (*str == '-') {
        sign = -1;
        str++;
    } else if (*str == '+') {
        str++;
    }

    int radix = (has_radix & 1) ? (int)js_to_int32(radix_d) : 0;
    if (radix == 0) {
        if (str[0] == '0' && (str[1] == 'x' || str[1] == 'X')) {
            radix = 16;
            str += 2;
        } else {
            radix = 10;
        }
    } else if (radix == 16 && str[0] == '0' && (str[1] == 'x' || str[1] == 'X')) {
        str += 2;
    }

    if (radix < 2 || radix > 36) return NAN;

    double result = 0.0;
    int digits = 0;
    while (*str) {
        unsigned char c = (unsigned char)*str;
        int d = -1;
        if (c >= '0' && c <= '9') d = c - '0';
        else if (c >= 'a' && c <= 'z') d = c - 'a' + 10;
        else if (c >= 'A' && c <= 'Z') d = c - 'A' + 10;
        if (d < 0 || d >= radix) break;
        result = result * (double)radix + (double)d;
        digits++;
        str++;
    }
    if (digits == 0) return NAN;
    return sign * result;
}
