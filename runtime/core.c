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

void *js_alloc(int64_t size) {
    void *ptr = calloc(1, (size_t)(size > 0 ? size : 1));
    if (ptr == NULL) {
        fputs("Fatal: out of memory in js_alloc\n", stderr);
        exit(1);
    }
    return ptr;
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
        fprintf(out, "%lld", (long long)value);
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

int32_t js_to_int32(double value) {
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
    if (isnan(value)) {
        strcpy(buf, "NaN");
    } else if (isinf(value)) {
        strcpy(buf, value < 0 ? "-Infinity" : "Infinity");
    } else if (value == 0.0) {
        strcpy(buf, "0");
    } else if (fabs(value) <= 9007199254740991.0 && trunc(value) == value) {
        snprintf(buf, sizeof(buf), "%lld", (long long)value);
    } else {
        snprintf(buf, sizeof(buf), "%.15g", value);
    }

    size_t len = strlen(buf);
    char *out = (char *)malloc(len + 1);
    if (out == NULL) {
        fputs("Fatal: out of memory in js_number_to_string\n", stderr);
        exit(1);
    }
    memcpy(out, buf, len + 1);
    return out;
}

const char *js_bool_to_string(uint8_t value) {
    return (value & 1) ? "true" : "false";
}

double js_string_to_number(const char *str) {
    if (str == NULL) return 0.0;
    while (*str == ' ' || *str == '\t' || *str == '\n' || *str == '\r') {
        str++;
    }
    if (*str == '\0') return 0.0;
    if (strcmp(str, "Infinity") == 0 || strcmp(str, "+Infinity") == 0) return INFINITY;
    if (strcmp(str, "-Infinity") == 0) return -INFINITY;

    char *end = NULL;
    double val = strtod(str, &end);
    while (*end == ' ' || *end == '\t' || *end == '\n' || *end == '\r') {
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
double js_math_exp(double x) { return exp(x); }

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

static bool js_rng_seeded = false;
double js_math_random(void) {
    if (!js_rng_seeded) {
        srand((unsigned int)time(NULL));
        js_rng_seeded = true;
    }
    return (double)rand() / ((double)RAND_MAX + 1.0);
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
