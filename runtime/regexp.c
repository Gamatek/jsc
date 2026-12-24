#include "runtime.h"

#include <ctype.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define RE_FLAG_G 1
#define RE_FLAG_I 2
#define RE_FLAG_M 4
#define RE_FLAG_S 8
#define RE_FLAG_U 16
#define RE_FLAG_Y 32
#define RE_FLAG_D 64

#define RE_MAX_GROUPS 32
#define RE_MAX_STEPS  1000000
#define RE_MAX_DEPTH  2000

typedef enum {
    RE_EMPTY,
    RE_LITERAL,
    RE_DOT,
    RE_CLASS,
    RE_ANCHOR_START,
    RE_ANCHOR_END,
    RE_WORD_BOUND,
    RE_NON_WORD_BOUND,
    RE_BACKREF,
    RE_SEQ,
    RE_ALT,
    RE_GROUP,
    RE_QUANT,
    RE_LOOKAHEAD,
} RENodeKind;

typedef struct RENode {
    RENodeKind kind;
    unsigned char ch;
    int group_idx;       // > 0 capturing, 0 non-capturing, or backref index
    int min;
    int max;             // -1 = unbounded
    uint8_t lazy;
    uint8_t negate;      // for RE_CLASS and RE_LOOKAHEAD (1 = negative)
    uint8_t bits[32];    // 256-bit bitmap for RE_CLASS
    struct RENode *a;    // child / left
    struct RENode *b;    // right (for RE_SEQ / RE_ALT)
} RENode;

struct JSRegExp {
    char *source;
    char *flags_str;
    uint8_t flags;
    int num_groups;
    int64_t last_index;
    RENode *root;
};

// --- Bitmap helpers ---
static void bits_set(uint8_t bits[32], unsigned char c) {
    bits[c >> 3] |= (uint8_t)(1U << (c & 7));
}

static int bits_get(const uint8_t bits[32], unsigned char c) {
    return (bits[c >> 3] >> (c & 7)) & 1;
}

static void bits_add_range(uint8_t bits[32], unsigned char lo, unsigned char hi, int ignore_case) {
    for (int c = lo; c <= hi; c++) {
        bits_set(bits, (unsigned char)c);
        if (ignore_case) {
            if (c >= 'a' && c <= 'z') bits_set(bits, (unsigned char)(c - 32));
            if (c >= 'A' && c <= 'Z') bits_set(bits, (unsigned char)(c + 32));
        }
    }
}

static int is_word_char(unsigned char c) {
    return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_';
}

static int is_space_char(unsigned char c) {
    return c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == '\f' || c == '\v';
}

static int is_line_term(unsigned char c) {
    return c == '\n' || c == '\r';
}

static void bits_add_shorthand(uint8_t bits[32], char s) {
    for (int c = 0; c < 256; c++) {
        int match = 0;
        if (s == 'd') match = (c >= '0' && c <= '9');
        else if (s == 'D') match = !(c >= '0' && c <= '9');
        else if (s == 'w') match = is_word_char((unsigned char)c);
        else if (s == 'W') match = !is_word_char((unsigned char)c);
        else if (s == 's') match = is_space_char((unsigned char)c);
        else if (s == 'S') match = !is_space_char((unsigned char)c);
        if (match) bits_set(bits, (unsigned char)c);
    }
}

static int chars_eq(unsigned char a, unsigned char b, uint8_t flags) {
    if (a == b) return 1;
    if (flags & RE_FLAG_I) {
        return tolower(a) == tolower(b);
    }
    return 0;
}

// --- Parser ---
typedef struct {
    const char *p;
    const char *end;
    uint8_t flags;
    int num_groups;
} REParser;

static RENode *re_node(RENodeKind kind) {
    RENode *n = (RENode *)js_alloc(sizeof(RENode));
    memset(n, 0, sizeof(RENode));
    n->kind = kind;
    return n;
}

static int hex_digit(char c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
}

static int re_parse_escape_char(REParser *ps) {
    if (ps->p >= ps->end) {
        js_throw(js_error_new_named("SyntaxError", "Invalid regular expression: trailing backslash"));
    }
    char c = *ps->p++;
    switch (c) {
        case 'n': return '\n';
        case 'r': return '\r';
        case 't': return '\t';
        case 'f': return '\f';
        case 'v': return '\v';
        case '0': return '\0';
        case 'x': {
            if (ps->p + 2 <= ps->end) {
                int h1 = hex_digit(ps->p[0]);
                int h2 = hex_digit(ps->p[1]);
                if (h1 >= 0 && h2 >= 0) {
                    ps->p += 2;
                    return (h1 << 4) | h2;
                }
            }
            return 'x';
        }
        case 'u': {
            if (ps->p < ps->end && ps->p[0] == '{') {
                const char *q = ps->p + 1;
                unsigned int val = 0;
                int digits = 0;
                while (q < ps->end && *q != '}') {
                    int h = hex_digit(*q++);
                    if (h < 0) { digits = -1; break; }
                    val = (val << 4) | (unsigned int)h;
                    digits++;
                }
                if (digits > 0 && q < ps->end && *q == '}') {
                    ps->p = q + 1;
                    return (int)(val & 0xFF);
                }
            } else if (ps->p + 4 <= ps->end) {
                int h0 = hex_digit(ps->p[0]);
                int h1 = hex_digit(ps->p[1]);
                int h2 = hex_digit(ps->p[2]);
                int h3 = hex_digit(ps->p[3]);
                if (h0 >= 0 && h1 >= 0 && h2 >= 0 && h3 >= 0) {
                    ps->p += 4;
                    return ((h0 << 12) | (h1 << 8) | (h2 << 4) | h3) & 0xFF;
                }
            }
            return 'u';
        }
        default: return (unsigned char)c;
    }
}

static RENode *re_parse_alt(REParser *ps);

static RENode *re_parse_class(REParser *ps) {
    RENode *n = re_node(RE_CLASS);
    int ignore_case = (ps->flags & RE_FLAG_I) != 0;
    if (ps->p < ps->end && *ps->p == '^') {
        n->negate = 1;
        ps->p++;
    }
    int closed = 0;
    while (ps->p < ps->end) {
        if (*ps->p == ']') {
            ps->p++;
            closed = 1;
            break;
        }
        int c1;
        if (*ps->p == '\\') {
            ps->p++;
            if (ps->p >= ps->end) break;
            char esc = *ps->p;
            if (esc == 'd' || esc == 'D' || esc == 'w' || esc == 'W' || esc == 's' || esc == 'S') {
                ps->p++;
                bits_add_shorthand(n->bits, esc);
                continue;
            }
            c1 = re_parse_escape_char(ps);
        } else {
            c1 = (unsigned char)*ps->p++;
        }
        if (ps->p + 1 < ps->end && ps->p[0] == '-' && ps->p[1] != ']') {
            ps->p++; // '-'
            int c2;
            if (*ps->p == '\\') {
                ps->p++;
                c2 = re_parse_escape_char(ps);
            } else {
                c2 = (unsigned char)*ps->p++;
            }
            if (c2 < c1) {
                js_throw(js_error_new_named("SyntaxError", "Invalid regular expression: range out of order in character class"));
            }
            bits_add_range(n->bits, (unsigned char)c1, (unsigned char)c2, ignore_case);
        } else {
            bits_add_range(n->bits, (unsigned char)c1, (unsigned char)c1, ignore_case);
        }
    }
    if (!closed) {
        js_throw(js_error_new_named("SyntaxError", "Invalid regular expression: missing ']'"));
    }
    return n;
}

static RENode *re_parse_atom(REParser *ps) {
    if (ps->p >= ps->end) return re_node(RE_EMPTY);
    char c = *ps->p++;
    switch (c) {
        case '.': return re_node(RE_DOT);
        case '^': return re_node(RE_ANCHOR_START);
        case '$': return re_node(RE_ANCHOR_END);
        case '[': return re_parse_class(ps);
        case '(': {
            int gidx = 0;
            if (ps->p < ps->end && *ps->p == '?') {
                ps->p++;
                if (ps->p >= ps->end) {
                    js_throw(js_error_new_named("SyntaxError", "Invalid regular expression: invalid group"));
                }
                char mod = *ps->p++;
                if (mod == ':' ) {
                    gidx = 0;
                } else if (mod == '=' || mod == '!') {
                    RENode *lh = re_node(RE_LOOKAHEAD);
                    lh->negate = (mod == '!') ? 1 : 0;
                    lh->a = re_parse_alt(ps);
                    if (ps->p >= ps->end || *ps->p != ')') {
                        js_throw(js_error_new_named("SyntaxError", "Invalid regular expression: unterminated group"));
                    }
                    ps->p++;
                    return lh;
                } else {
                    js_throw(js_error_new_named("SyntaxError", "Invalid regular expression: unsupported group syntax"));
                }
            } else {
                if (ps->num_groups + 1 >= RE_MAX_GROUPS) {
                    js_throw(js_error_new_named("SyntaxError", "Invalid regular expression: too many capture groups"));
                }
                gidx = ++ps->num_groups;
            }
            RENode *g = re_node(RE_GROUP);
            g->group_idx = gidx;
            g->a = re_parse_alt(ps);
            if (ps->p >= ps->end || *ps->p != ')') {
                js_throw(js_error_new_named("SyntaxError", "Invalid regular expression: unterminated '('"));
            }
            ps->p++;
            return g;
        }
        case '\\': {
            if (ps->p >= ps->end) {
                js_throw(js_error_new_named("SyntaxError", "Invalid regular expression: trailing backslash"));
            }
            char esc = *ps->p;
            if (esc == 'b') { ps->p++; return re_node(RE_WORD_BOUND); }
            if (esc == 'B') { ps->p++; return re_node(RE_NON_WORD_BOUND); }
            if (esc == 'd' || esc == 'D' || esc == 'w' || esc == 'W' || esc == 's' || esc == 'S') {
                ps->p++;
                RENode *cls = re_node(RE_CLASS);
                bits_add_shorthand(cls->bits, esc);
                return cls;
            }
            if (esc >= '1' && esc <= '9') {
                ps->p++;
                RENode *br = re_node(RE_BACKREF);
                br->group_idx = esc - '0';
                return br;
            }
            RENode *lit = re_node(RE_LITERAL);
            lit->ch = (unsigned char)re_parse_escape_char(ps);
            return lit;
        }
        case ')':
        case '*':
        case '+':
        case '?':
            js_throw(js_error_new_named("SyntaxError", "Invalid regular expression: nothing to repeat"));
        default: {
            RENode *lit = re_node(RE_LITERAL);
            lit->ch = (unsigned char)c;
            return lit;
        }
    }
}

static int parse_uint(REParser *ps) {
    const char *start = ps->p;
    int val = 0;
    while (ps->p < ps->end && isdigit((unsigned char)*ps->p)) {
        int d = *ps->p++ - '0';
        if (val > 100000) val = 100000;
        else val = val * 10 + d;
    }
    return ps->p == start ? -1 : val;
}

static RENode *re_parse_piece(REParser *ps) {
    RENode *atom = re_parse_atom(ps);
    if (ps->p >= ps->end) return atom;

    int min = -1, max = -1;
    if (*ps->p == '*') { ps->p++; min = 0; max = -1; }
    else if (*ps->p == '+') { ps->p++; min = 1; max = -1; }
    else if (*ps->p == '?') { ps->p++; min = 0; max = 1; }
    else if (*ps->p == '{') {
        const char *saved = ps->p++;
        int m = parse_uint(ps);
        if (m >= 0 && ps->p < ps->end) {
            if (*ps->p == '}') {
                ps->p++;
                min = m; max = m;
            } else if (*ps->p == ',') {
                ps->p++;
                if (ps->p < ps->end && *ps->p == '}') {
                    ps->p++;
                    min = m; max = -1;
                } else {
                    int n = parse_uint(ps);
                    if (n >= 0 && ps->p < ps->end && *ps->p == '}') {
                        ps->p++;
                        if (n < m) {
                            js_throw(js_error_new_named("SyntaxError", "Invalid regular expression: numbers out of order in {} quantifier"));
                        }
                        min = m; max = n;
                    } else {
                        ps->p = saved;
                    }
                }
            } else {
                ps->p = saved;
            }
        } else {
            ps->p = saved;
        }
    }

    if (min < 0) return atom;
    if (atom->kind == RE_ANCHOR_START || atom->kind == RE_ANCHOR_END || atom->kind == RE_WORD_BOUND || atom->kind == RE_NON_WORD_BOUND) {
        return atom;
    }
    RENode *q = re_node(RE_QUANT);
    q->min = min;
    q->max = max;
    q->a = atom;
    if (ps->p < ps->end && *ps->p == '?') {
        ps->p++;
        q->lazy = 1;
    }
    return q;
}

static RENode *re_parse_seq(REParser *ps) {
    RENode *head = NULL;
    while (ps->p < ps->end && *ps->p != '|' && *ps->p != ')') {
        RENode *piece = re_parse_piece(ps);
        if (head == NULL) {
            head = piece;
        } else {
            RENode *seq = re_node(RE_SEQ);
            seq->a = head;
            seq->b = piece;
            head = seq;
        }
    }
    return head ? head : re_node(RE_EMPTY);
}

static RENode *re_parse_alt(REParser *ps) {
    RENode *left = re_parse_seq(ps);
    while (ps->p < ps->end && *ps->p == '|') {
        ps->p++;
        RENode *right = re_parse_seq(ps);
        RENode *alt = re_node(RE_ALT);
        alt->a = left;
        alt->b = right;
        left = alt;
    }
    return left;
}

// --- Continuation-passing recursive backtracking matcher ---
typedef struct {
    const char *str;
    size_t len;
    uint8_t flags;
    int num_groups;
    int64_t g_start[RE_MAX_GROUPS];
    int64_t g_end[RE_MAX_GROUPS];
    int steps;
    int depth;
    int64_t *save_buf;
    size_t save_top;
    size_t save_cap;
} REMatchCtx;

typedef struct RECont {
    RENode *node;
    struct RECont *next;
} RECont;

static size_t re_save_groups(REMatchCtx *ctx) {
    size_t ng = (size_t)(ctx->num_groups + 1);
    size_t need = ctx->save_top + ng * 2;
    if (need > ctx->save_cap) {
        size_t new_cap = ctx->save_cap > 0 ? ctx->save_cap * 2 : 128;
        while (new_cap < need) new_cap *= 2;
        int64_t *next = (int64_t *)realloc(ctx->save_buf, new_cap * sizeof(int64_t));
        if (!next) {
            fprintf(stderr, "Fatal error: out of memory in RegExp matcher\n");
            exit(1);
        }
        ctx->save_buf = next;
        ctx->save_cap = new_cap;
    }
    size_t mark = ctx->save_top;
    memcpy(ctx->save_buf + mark, ctx->g_start, ng * sizeof(int64_t));
    memcpy(ctx->save_buf + mark + ng, ctx->g_end, ng * sizeof(int64_t));
    ctx->save_top = need;
    return mark;
}

static void re_restore_groups(REMatchCtx *ctx, size_t mark) {
    size_t ng = (size_t)(ctx->num_groups + 1);
    memcpy(ctx->g_start, ctx->save_buf + mark, ng * sizeof(int64_t));
    memcpy(ctx->g_end, ctx->save_buf + mark + ng, ng * sizeof(int64_t));
    ctx->save_top = mark;
}

static void re_discard_groups(REMatchCtx *ctx, size_t mark) {
    ctx->save_top = mark;
}

static int re_match_single_char_atom(REMatchCtx *ctx, RENode *atom, size_t pos) {
    if (pos >= ctx->len) return 0;
    unsigned char c = (unsigned char)ctx->str[pos];
    if (atom->kind == RE_LITERAL) {
        return chars_eq(c, atom->ch, ctx->flags);
    }
    if (atom->kind == RE_DOT) {
        return (ctx->flags & RE_FLAG_S) || !is_line_term(c);
    }
    if (atom->kind == RE_CLASS) {
        int hit = bits_get(atom->bits, c);
        return atom->negate ? !hit : hit;
    }
    return 0;
}

static int re_match(REMatchCtx *ctx, RENode *node, size_t pos, RECont *cont);

static int re_exec_cont(REMatchCtx *ctx, size_t pos, RECont *cont) {
    if (cont == NULL) return 1;
    return re_match(ctx, cont->node, pos, cont->next);
}

static int re_match_quant(REMatchCtx *ctx, RENode *q, int count, size_t pos, RECont *cont) {
    if (++ctx->steps > RE_MAX_STEPS) return 0;
    if (ctx->depth >= RE_MAX_DEPTH) return 0;

    // Iterative fast path for single-character atoms (RE_LITERAL, RE_DOT, RE_CLASS):
    // O(1) C stack depth even on inputs like "a".repeat(10000) against /a+/.
    if (count == 0 && (q->a->kind == RE_LITERAL || q->a->kind == RE_DOT || q->a->kind == RE_CLASS)) {
        size_t cur = pos;
        int matched = 0;
        while (matched < q->min) {
            if (!re_match_single_char_atom(ctx, q->a, cur)) return 0;
            cur++;
            matched++;
        }
        if (q->lazy) {
            while (1) {
                if (re_exec_cont(ctx, cur, cont)) return 1;
                if (q->max >= 0 && matched >= q->max) return 0;
                if (!re_match_single_char_atom(ctx, q->a, cur)) return 0;
                cur++;
                matched++;
                if (++ctx->steps > RE_MAX_STEPS) return 0;
            }
        }
        size_t min_pos = cur;
        while ((q->max < 0 || matched < q->max) && re_match_single_char_atom(ctx, q->a, cur)) {
            cur++;
            matched++;
        }
        for (size_t p = cur; ; p--) {
            if (re_exec_cont(ctx, p, cont)) return 1;
            if (p == min_pos) break;
            if (++ctx->steps > RE_MAX_STEPS) return 0;
        }
        return 0;
    }

    ctx->depth++;
    int result = 0;

    if (count < q->min) {
        size_t mark = re_save_groups(ctx);
        RENode cont_q = *q;
        cont_q.min = q->min - 1;
        cont_q.max = q->max > 0 ? q->max - 1 : q->max;
        RECont next_c = { .node = &cont_q, .next = cont };
        if (re_match(ctx, q->a, pos, &next_c)) {
            re_discard_groups(ctx, mark);
            result = 1;
        } else {
            re_restore_groups(ctx, mark);
        }
        ctx->depth--;
        return result;
    }

    // count >= min: we can stop here (lazy tries stopping first!)
    if (q->lazy) {
        if (re_exec_cont(ctx, pos, cont)) {
            ctx->depth--;
            return 1;
        }
    }

    int can_more = (q->max < 0) || (count < q->max);
    if (can_more) {
        size_t mark = re_save_groups(ctx);

        // Guard against zero-length infinite loops: only allow repeating if pos advances
        RENode step_marker;
        memset(&step_marker, 0, sizeof(step_marker));
        step_marker.kind = RE_QUANT;
        step_marker.min = 0;
        step_marker.max = q->max > 0 ? q->max - count - 1 : q->max;
        step_marker.lazy = q->lazy;
        step_marker.a = q->a;
        // Pass sentinel via group_idx = -1 - (int)pos to detect non-advancing match
        step_marker.group_idx = -1 - (int)pos;
        RECont next_c = { .node = &step_marker, .next = cont };
        if (re_match(ctx, q->a, pos, &next_c)) {
            re_discard_groups(ctx, mark);
            ctx->depth--;
            return 1;
        }
        re_restore_groups(ctx, mark);
    }

    if (!q->lazy) {
        if (re_exec_cont(ctx, pos, cont)) {
            ctx->depth--;
            return 1;
        }
    }
    ctx->depth--;
    return 0;
}

// Group-end pseudo node stored on stack
static int re_match(REMatchCtx *ctx, RENode *node, size_t pos, RECont *cont) {
    if (++ctx->steps > RE_MAX_STEPS) return 0;
    if (ctx->depth >= RE_MAX_DEPTH) return 0;
    ctx->depth++;
    int res = 0;

    switch (node->kind) {
        case RE_EMPTY:
            res = re_exec_cont(ctx, pos, cont);
            break;

        case RE_LITERAL:
            if (pos < ctx->len && chars_eq((unsigned char)ctx->str[pos], node->ch, ctx->flags)) {
                res = re_exec_cont(ctx, pos + 1, cont);
            }
            break;

        case RE_DOT:
            if (pos < ctx->len) {
                if ((ctx->flags & RE_FLAG_S) || !is_line_term((unsigned char)ctx->str[pos])) {
                    res = re_exec_cont(ctx, pos + 1, cont);
                }
            }
            break;

        case RE_CLASS:
            if (pos < ctx->len) {
                int hit = bits_get(node->bits, (unsigned char)ctx->str[pos]);
                if (node->negate) hit = !hit;
                if (hit) res = re_exec_cont(ctx, pos + 1, cont);
            }
            break;

        case RE_ANCHOR_START:
            if (pos == 0 || ((ctx->flags & RE_FLAG_M) && is_line_term((unsigned char)ctx->str[pos - 1]))) {
                res = re_exec_cont(ctx, pos, cont);
            }
            break;

        case RE_ANCHOR_END:
            if (pos == ctx->len || ((ctx->flags & RE_FLAG_M) && is_line_term((unsigned char)ctx->str[pos]))) {
                res = re_exec_cont(ctx, pos, cont);
            }
            break;

        case RE_WORD_BOUND:
        case RE_NON_WORD_BOUND: {
            int prev_w = (pos > 0) && is_word_char((unsigned char)ctx->str[pos - 1]);
            int next_w = (pos < ctx->len) && is_word_char((unsigned char)ctx->str[pos]);
            int is_b = (prev_w != next_w);
            if (node->kind == RE_WORD_BOUND ? is_b : !is_b) {
                res = re_exec_cont(ctx, pos, cont);
            }
            break;
        }

        case RE_BACKREF: {
            int idx = node->group_idx;
            if (idx > ctx->num_groups || ctx->g_start[idx] < 0) {
                // Unmatched capture group matches empty string in JS
                res = re_exec_cont(ctx, pos, cont);
                break;
            }
            size_t gs = (size_t)ctx->g_start[idx];
            size_t gl = (size_t)(ctx->g_end[idx] - ctx->g_start[idx]);
            if (pos + gl <= ctx->len) {
                int eq = 1;
                for (size_t i = 0; i < gl; i++) {
                    if (!chars_eq((unsigned char)ctx->str[pos + i], (unsigned char)ctx->str[gs + i], ctx->flags)) {
                        eq = 0;
                        break;
                    }
                }
                if (eq) res = re_exec_cont(ctx, pos + gl, cont);
            }
            break;
        }

        case RE_SEQ: {
            RECont c2 = { .node = node->b, .next = cont };
            res = re_match(ctx, node->a, pos, &c2);
            break;
        }

        case RE_ALT: {
            size_t mark = re_save_groups(ctx);
            if (re_match(ctx, node->a, pos, cont)) {
                re_discard_groups(ctx, mark);
                res = 1;
            } else {
                re_restore_groups(ctx, mark);
                res = re_match(ctx, node->b, pos, cont);
            }
            break;
        }

        case RE_GROUP: {
            if (node->group_idx < 0) {
                // Internal close-group marker (encoded as -1 - gidx)
                int gidx = -1 - node->group_idx;
                int64_t prev_end = ctx->g_end[gidx];
                ctx->g_end[gidx] = (int64_t)pos;
                if (re_exec_cont(ctx, pos, cont)) {
                    res = 1;
                } else {
                    ctx->g_end[gidx] = prev_end;
                }
                break;
            }
            if (node->group_idx == 0) {
                res = re_match(ctx, node->a, pos, cont);
                break;
            }
            int gidx = node->group_idx;
            int64_t prev_start = ctx->g_start[gidx];
            int64_t prev_end = ctx->g_end[gidx];
            ctx->g_start[gidx] = (int64_t)pos;
            ctx->g_end[gidx] = -1;
            RENode close_marker;
            memset(&close_marker, 0, sizeof(close_marker));
            close_marker.kind = RE_GROUP;
            close_marker.group_idx = -1 - gidx;
            RECont c_close = { .node = &close_marker, .next = cont };
            if (re_match(ctx, node->a, pos, &c_close)) {
                res = 1;
            } else {
                ctx->g_start[gidx] = prev_start;
                ctx->g_end[gidx] = prev_end;
            }
            break;
        }

        case RE_QUANT: {
            if (node->group_idx < 0) {
                // Zero-progress guard from re_match_quant
                size_t prev_pos = (size_t)(-1 - node->group_idx);
                if (pos == prev_pos) {
                    res = re_exec_cont(ctx, pos, cont);
                } else {
                    RENode clean = *node;
                    clean.group_idx = 0;
                    res = re_match_quant(ctx, &clean, 0, pos, cont);
                }
            } else {
                res = re_match_quant(ctx, node, 0, pos, cont);
            }
            break;
        }

        case RE_LOOKAHEAD: {
            size_t mark = re_save_groups(ctx);
            int ok = re_match(ctx, node->a, pos, NULL);
            if (node->negate) {
                re_restore_groups(ctx, mark);
                if (!ok) res = re_exec_cont(ctx, pos, cont);
            } else if (ok) {
                re_discard_groups(ctx, mark);
                res = re_exec_cont(ctx, pos, cont);
            } else {
                re_restore_groups(ctx, mark);
            }
            break;
        }
    }
    ctx->depth--;
    return res;
}

static int re_exec_at(JSRegExp *re, const char *str, size_t len, size_t start_pos, int sticky, REMatchCtx *out_ctx) {
    // Wrap root inside capturing group 0 via stack node so g_start[0]..g_end[0] holds exact full match
    RENode close0;
    memset(&close0, 0, sizeof(close0));
    close0.kind = RE_GROUP;
    close0.group_idx = -1 - 0;
    RECont c_end = { .node = &close0, .next = NULL };

    memset(out_ctx, 0, sizeof(*out_ctx));
    out_ctx->str = str;
    out_ctx->len = len;
    out_ctx->flags = re->flags;
    out_ctx->num_groups = re->num_groups;

    for (size_t pos = start_pos; pos <= len; pos++) {
        out_ctx->steps = 0;
        out_ctx->depth = 0;
        out_ctx->save_top = 0;
        for (int i = 0; i <= re->num_groups; i++) {
            out_ctx->g_start[i] = -1;
            out_ctx->g_end[i] = -1;
        }
        out_ctx->g_start[0] = (int64_t)pos;
        if (re_match(out_ctx, re->root, pos, &c_end)) {
            free(out_ctx->save_buf);
            out_ctx->save_buf = NULL;
            out_ctx->save_cap = 0;
            return 1;
        }
        if (sticky) break;
    }
    free(out_ctx->save_buf);
    out_ctx->save_buf = NULL;
    out_ctx->save_cap = 0;
    return 0;
}

// --- Public API ---

JSRegExp *js_regexp_new(const char *pattern, const char *flags_in) {
    const char *pat = pattern ? pattern : "";
    const char *fl = flags_in ? flags_in : "";
    uint8_t flags = 0;
    for (const char *q = fl; *q; q++) {
        uint8_t bit = 0;
        switch (*q) {
            case 'g': bit = RE_FLAG_G; break;
            case 'i': bit = RE_FLAG_I; break;
            case 'm': bit = RE_FLAG_M; break;
            case 's': bit = RE_FLAG_S; break;
            case 'u': bit = RE_FLAG_U; break;
            case 'y': bit = RE_FLAG_Y; break;
            case 'd': bit = RE_FLAG_D; break;
            default:
                js_throw(js_error_new_named("SyntaxError", "Invalid regular expression flags"));
        }
        if (flags & bit) {
            js_throw(js_error_new_named("SyntaxError", "Duplicate regular expression flag"));
        }
        flags |= bit;
    }

    char sorted[10];
    int si = 0;
    if (flags & RE_FLAG_D) sorted[si++] = 'd';
    if (flags & RE_FLAG_G) sorted[si++] = 'g';
    if (flags & RE_FLAG_I) sorted[si++] = 'i';
    if (flags & RE_FLAG_M) sorted[si++] = 'm';
    if (flags & RE_FLAG_S) sorted[si++] = 's';
    if (flags & RE_FLAG_U) sorted[si++] = 'u';
    if (flags & RE_FLAG_Y) sorted[si++] = 'y';
    sorted[si] = '\0';

    REParser ps = { .p = pat, .end = pat + strlen(pat), .flags = flags, .num_groups = 0 };
    RENode *root = re_parse_alt(&ps);
    if (ps.p < ps.end) {
        js_throw(js_error_new_named("SyntaxError", "Invalid regular expression: unmatched ')'"));
    }

    JSRegExp *re = (JSRegExp *)js_alloc(sizeof(JSRegExp));
    re->source = pat[0] == '\0' ? js_str_dup_len("(?:)", 4) : js_str_dup_len(pat, strlen(pat));
    re->flags_str = js_str_dup_len(sorted, (size_t)si);
    re->flags = flags;
    re->num_groups = ps.num_groups;
    re->last_index = 0;
    re->root = root;
    return re;
}

const char *js_regexp_source(JSRegExp *re) { return re ? re->source : "(?:)"; }
const char *js_regexp_flags(JSRegExp *re) { return re ? re->flags_str : ""; }
bool js_regexp_has_flag(JSRegExp *re, uint8_t bit) { return re != NULL && (re->flags & bit) != 0; }
double js_regexp_get_last_index(JSRegExp *re) { return re ? (double)re->last_index : 0.0; }
void js_regexp_set_last_index(JSRegExp *re, double idx) {
    if (!re) return;
    if (isnan(idx) || idx < 0.0) re->last_index = 0;
    else re->last_index = (int64_t)idx;
}

char *js_regexp_to_string(JSRegExp *re) {
    void *sb = js_sb_new(32);
    js_sb_append(sb, "/");
    js_sb_append(sb, re->source);
    js_sb_append(sb, "/");
    js_sb_append(sb, re->flags_str);
    return js_sb_finish(sb);
}

void js_print_regexp(JSRegExp *re) {
    js_print_string(js_regexp_to_string(re));
}

bool js_regexp_test(JSRegExp *re, const char *str) {
    const char *s = str ? str : "";
    size_t len = strlen(s);
    int use_li = (re->flags & (RE_FLAG_G | RE_FLAG_Y)) != 0;
    size_t start = use_li ? (size_t)(re->last_index < 0 ? 0 : re->last_index) : 0;
    if (use_li && start > len) {
        re->last_index = 0;
        return false;
    }
    REMatchCtx ctx;
    int sticky = (re->flags & RE_FLAG_Y) != 0;
    if (!re_exec_at(re, s, len, start, sticky, &ctx)) {
        if (use_li) re->last_index = 0;
        return false;
    }
    if (use_li) re->last_index = ctx.g_end[0];
    return true;
}

JSArray *js_regexp_exec(JSRegExp *re, const char *str) {
    const char *s = str ? str : "";
    size_t len = strlen(s);
    int use_li = (re->flags & (RE_FLAG_G | RE_FLAG_Y)) != 0;
    size_t start = use_li ? (size_t)(re->last_index < 0 ? 0 : re->last_index) : 0;
    if (use_li && start > len) {
        re->last_index = 0;
        return NULL;
    }
    REMatchCtx ctx;
    int sticky = (re->flags & RE_FLAG_Y) != 0;
    if (!re_exec_at(re, s, len, start, sticky, &ctx)) {
        if (use_li) re->last_index = 0;
        return NULL;
    }
    if (use_li) re->last_index = ctx.g_end[0];

    int count = re->num_groups + 1;
    JSArray *arr = js_array_new_sized((int64_t)sizeof(char *), (int64_t)count);
    char **data = (char **)arr->data;
    for (int i = 0; i < count; i++) {
        if (ctx.g_start[i] >= 0 && ctx.g_end[i] >= ctx.g_start[i]) {
            data[i] = js_str_dup_len(s + ctx.g_start[i], (size_t)(ctx.g_end[i] - ctx.g_start[i]));
        } else {
            data[i] = js_str_dup_len("", 0);
        }
    }
    return arr;
}

double js_string_search_regex(const char *str, JSRegExp *re) {
    const char *s = str ? str : "";
    size_t len = strlen(s);
    REMatchCtx ctx;
    if (!re_exec_at(re, s, len, 0, 0, &ctx)) return -1.0;
    return (double)ctx.g_start[0];
}

JSArray *js_string_match_regex(const char *str, JSRegExp *re) {
    const char *s = str ? str : "";
    if (!(re->flags & RE_FLAG_G)) {
        return js_regexp_exec(re, s);
    }
    size_t len = strlen(s);
    re->last_index = 0;
    JSArray *arr = js_array_new((int64_t)sizeof(char *), 4);
    size_t pos = 0;
    int found = 0;
    while (pos <= len) {
        REMatchCtx ctx;
        if (!re_exec_at(re, s, len, pos, 0, &ctx)) break;
        found = 1;
        size_t ms = (size_t)ctx.g_start[0];
        size_t me = (size_t)ctx.g_end[0];
        char *mstr = js_str_dup_len(s + ms, me - ms);
        void *slot = js_array_push_slot(arr);
        *(char **)slot = mstr;
        pos = (me == ms) ? me + 1 : me;
    }
    return found ? arr : NULL;
}

static void sb_append_repl(void *sb, const char *s, size_t len, const REMatchCtx *ctx, const char *repl) {
    for (const char *q = repl; *q; q++) {
        if (*q == '$' && q[1] != '\0') {
            char next = q[1];
            if (next == '$') { js_sb_append(sb, "$"); q++; continue; }
            if (next == '&') {
                js_sb_append(sb, js_str_dup_len(s + ctx->g_start[0], (size_t)(ctx->g_end[0] - ctx->g_start[0])));
                q++; continue;
            }
            if (next == '`') {
                js_sb_append(sb, js_str_dup_len(s, (size_t)ctx->g_start[0]));
                q++; continue;
            }
            if (next == '\'') {
                js_sb_append(sb, js_str_dup_len(s + ctx->g_end[0], len - (size_t)ctx->g_end[0]));
                q++; continue;
            }
            if (next >= '1' && next <= '9') {
                int g = next - '0';
                if (g <= ctx->num_groups) {
                    if (ctx->g_start[g] >= 0 && ctx->g_end[g] >= ctx->g_start[g]) {
                        js_sb_append(sb, js_str_dup_len(s + ctx->g_start[g], (size_t)(ctx->g_end[g] - ctx->g_start[g])));
                    }
                    q++; continue;
                }
            }
        }
        char tmp[2] = { *q, '\0' };
        js_sb_append(sb, tmp);
    }
}

char *js_string_replace_regex(const char *str, JSRegExp *re, const char *repl, uint8_t force_all) {
    const char *s = str ? str : "";
    const char *r = repl ? repl : "";
    size_t len = strlen(s);
    int is_global = force_all || ((re->flags & RE_FLAG_G) != 0);
    if (is_global) re->last_index = 0;

    void *sb = js_sb_new(len + 16);
    size_t cursor = 0;
    size_t search_pos = 0;
    while (search_pos <= len) {
        REMatchCtx ctx;
        if (!re_exec_at(re, s, len, search_pos, 0, &ctx)) break;
        size_t ms = (size_t)ctx.g_start[0];
        size_t me = (size_t)ctx.g_end[0];
        if (ms > cursor) {
            js_sb_append(sb, js_str_dup_len(s + cursor, ms - cursor));
        }
        sb_append_repl(sb, s, len, &ctx, r);
        cursor = me;
        if (!is_global) break;
        if (me == ms) {
            if (me < len) {
                char tmp[2] = { s[me], '\0' };
                js_sb_append(sb, tmp);
                cursor = me + 1;
            }
            search_pos = me + 1;
        } else {
            search_pos = me;
        }
    }
    if (cursor < len) {
        js_sb_append(sb, js_str_dup_len(s + cursor, len - cursor));
    }
    return js_sb_finish(sb);
}

JSArray *js_string_split_regex(const char *str, JSRegExp *re) {
    const char *s = str ? str : "";
    size_t len = strlen(s);
    JSArray *arr = js_array_new((int64_t)sizeof(char *), 4);
    size_t cursor = 0;
    size_t search_pos = 0;
    while (search_pos <= len) {
        REMatchCtx ctx;
        if (!re_exec_at(re, s, len, search_pos, 0, &ctx)) break;
        size_t ms = (size_t)ctx.g_start[0];
        size_t me = (size_t)ctx.g_end[0];
        if (ms == me && ms == 0 && len > 0) {
            search_pos = 1;
            continue;
        }
        if (ms == me && me == len) break;
        *(char **)js_array_push_slot(arr) = js_str_dup_len(s + cursor, ms - cursor);
        cursor = me;
        search_pos = (me == ms) ? me + 1 : me;
    }
    *(char **)js_array_push_slot(arr) = js_str_dup_len(s + cursor, len - cursor);
    return arr;
}
