#include "runtime.h"

#include <ctype.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#ifdef _WIN32
#include <direct.h>
#define JSC_GETCWD(buf, sz) _getcwd(buf, (int)(sz))
#define JSC_PLATFORM_WIN32 1
#else
#include <unistd.h>
#define JSC_GETCWD(buf, sz) getcwd(buf, sz)
#define JSC_PLATFORM_WIN32 0
#endif

static bool path_is_win32(int8_t mode) {
    return mode < 0 ? (JSC_PLATFORM_WIN32 != 0) : (mode != 0);
}

static bool is_sep(char c, bool w) {
    return w ? (c == '/' || c == '\\') : (c == '/');
}

static char sep_char(bool w) {
    return w ? '\\' : '/';
}

static bool char_eq(char a, char b, bool w) {
    if (w) return tolower((unsigned char)a) == tolower((unsigned char)b);
    return a == b;
}

static bool is_drive_letter(char c) {
    return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z');
}

static bool is_abs_str(const char *p, bool w) {
    if (!p || p[0] == '\0') return false;
    if (!w) return p[0] == '/';
    if (is_sep(p[0], true)) return true;
    return is_drive_letter(p[0]) && p[1] == ':' && is_sep(p[2], true);
}

// Returns length of root prefix (e.g. "/" -> 1, "C:\" -> 3, "C:" -> 2, "\\srv\share\" -> len).
static size_t root_len(const char *p, bool w) {
    if (!p || p[0] == '\0') return 0;
    size_t len = strlen(p);
    if (!w) return p[0] == '/' ? 1 : 0;

    if (len >= 2 && is_drive_letter(p[0]) && p[1] == ':') {
        if (len >= 3 && is_sep(p[2], true)) return 3;
        return 2;
    }
    if (is_sep(p[0], true)) {
        if (len >= 2 && is_sep(p[1], true) && (len == 2 || !is_sep(p[2], true))) {
            // UNC: \\server\share\...
            size_t i = 2;
            while (i < len && !is_sep(p[i], true)) i++;
            if (i < len && i > 2) {
                size_t j = i + 1;
                while (j < len && is_sep(p[j], true)) j++;
                if (j < len) {
                    size_t k = j;
                    while (k < len && !is_sep(p[k], true)) k++;
                    if (k < len && is_sep(p[k], true)) return k + 1;
                    return k;
                }
            }
        }
        return 1;
    }
    return 0;
}

static char *dup_slice(const char *s, size_t start, size_t end) {
    if (end <= start) return js_str_dup_len("", 0);
    return js_str_dup_len(s + start, end - start);
}

static char *get_cwd_str(bool w) {
    char buf[4096];
    if (JSC_GETCWD(buf, sizeof(buf))) {
        return js_str_dup_len(buf, strlen(buf));
    }
    return js_str_dup_len(w ? "C:\\" : "/", w ? 3 : 1);
}

const char *js_path_sep(int8_t mode) {
    return path_is_win32(mode) ? "\\" : "/";
}

const char *js_path_delimiter(int8_t mode) {
    return path_is_win32(mode) ? ";" : ":";
}

bool js_path_is_absolute(const char *p, int8_t mode) {
    return is_abs_str(p, path_is_win32(mode));
}

static char *normalize_core(const char *p, bool w) {
    if (!p || p[0] == '\0') return js_str_dup_len(".", 1);
    size_t len = strlen(p);
    bool trailing_sep = is_sep(p[len - 1], w);
    char sep = sep_char(w);

    size_t rlen = root_len(p, w);
    bool is_abs = rlen > 0 && (is_sep(p[0], w) || (w && rlen >= 3 && is_sep(p[2], true)));
    bool has_drive_rel = w && rlen == 2 && is_drive_letter(p[0]) && p[1] == ':';

    char *root_buf = (char *)js_xmalloc(rlen + 2);
    size_t rout = 0;
    if (w && rlen >= 3 && is_sep(p[0], true) && is_sep(p[1], true)) {
        // UNC root normalized with backslashes
        root_buf[rout++] = '\\';
        root_buf[rout++] = '\\';
        size_t i = 2;
        while (i < rlen && !is_sep(p[i], true)) root_buf[rout++] = p[i++];
        if (i < rlen) {
            root_buf[rout++] = '\\';
            while (i < rlen && is_sep(p[i], true)) i++;
            while (i < rlen && !is_sep(p[i], true)) root_buf[rout++] = p[i++];
            if (i < rlen) root_buf[rout++] = '\\';
        }
    } else {
        for (size_t i = 0; i < rlen; i++) {
            root_buf[rout++] = is_sep(p[i], w) ? sep : p[i];
        }
    }
    root_buf[rout] = '\0';

    // Split remainder into segments
    size_t seg_cap = 16;
    size_t seg_count = 0;
    const char **seg_ptr = (const char **)js_xmalloc(seg_cap * sizeof(const char *));
    size_t *seg_len = (size_t *)js_xmalloc(seg_cap * sizeof(size_t));

    size_t pos = rlen;
    while (pos < len) {
        while (pos < len && is_sep(p[pos], w)) pos++;
        if (pos >= len) break;
        size_t start = pos;
        while (pos < len && !is_sep(p[pos], w)) pos++;
        size_t slen = pos - start;

        if (slen == 1 && p[start] == '.') {
            continue;
        }
        if (slen == 2 && p[start] == '.' && p[start + 1] == '.') {
            if (seg_count > 0 && !(seg_len[seg_count - 1] == 2 && seg_ptr[seg_count - 1][0] == '.' && seg_ptr[seg_count - 1][1] == '.')) {
                seg_count--;
            } else if (!is_abs) {
                if (seg_count == seg_cap) {
                    seg_cap *= 2;
                    seg_ptr = (const char **)js_xrealloc(seg_ptr, seg_cap * sizeof(const char *));
                    seg_len = (size_t *)js_xrealloc(seg_len, seg_cap * sizeof(size_t));
                }
                seg_ptr[seg_count] = p + start;
                seg_len[seg_count] = 2;
                seg_count++;
            }
            continue;
        }
        if (seg_count == seg_cap) {
            seg_cap *= 2;
            seg_ptr = (const char **)js_xrealloc(seg_ptr, seg_cap * sizeof(const char *));
            seg_len = (size_t *)js_xrealloc(seg_len, seg_cap * sizeof(size_t));
        }
        seg_ptr[seg_count] = p + start;
        seg_len[seg_count] = slen;
        seg_count++;
    }

    // Build output
    size_t out_cap = rout + len + 4;
    char *out = (char *)js_xmalloc(out_cap);
    size_t opos = 0;
    if (rout > 0) {
        memcpy(out, root_buf, rout);
        opos = rout;
    }
    for (size_t i = 0; i < seg_count; i++) {
        if (i > 0) out[opos++] = sep;
        memcpy(out + opos, seg_ptr[i], seg_len[i]);
        opos += seg_len[i];
    }

    if (seg_count == 0) {
        if (has_drive_rel) {
            if (trailing_sep) {
                out[opos++] = sep;
            } else {
                out[opos++] = '.';
            }
        } else if (rout == 0) {
            if (trailing_sep) {
                out[opos++] = '.';
                out[opos++] = sep;
            } else {
                out[opos++] = '.';
            }
        }
    } else if (trailing_sep) {
        out[opos++] = sep;
    }

    free(root_buf);
    free(seg_ptr);
    free(seg_len);

    char *res = js_str_dup_len(out, opos);
    free(out);
    return res;
}

char *js_path_normalize(const char *p, int8_t mode) {
    return normalize_core(p, path_is_win32(mode));
}

char *js_path_join(const JSArray *parts, int8_t mode) {
    bool w = path_is_win32(mode);
    if (!parts || parts->length == 0) return js_str_dup_len(".", 1);

    char sep = sep_char(w);
    char **items = (char **)parts->data;
    size_t cap = 64;
    size_t len = 0;
    char *buf = (char *)js_xmalloc(cap);
    bool any = false;

    for (int64_t i = 0; i < parts->length; i++) {
        const char *s = items[i];
        if (!s || s[0] == '\0') continue;
        size_t slen = strlen(s);
        size_t need = len + slen + 2;
        if (need > cap) {
            while (cap < need) cap *= 2;
            buf = (char *)js_xrealloc(buf, cap);
        }
        if (any) buf[len++] = sep;
        memcpy(buf + len, s, slen);
        len += slen;
        any = true;
    }
    if (!any) {
        free(buf);
        return js_str_dup_len(".", 1);
    }
    buf[len] = '\0';
    char *res = normalize_core(buf, w);
    free(buf);
    return res;
}

static char *strip_trailing_sep(const char *p, bool w) {
    size_t len = strlen(p);
    size_t rlen = root_len(p, w);
    while (len > rlen && is_sep(p[len - 1], w)) len--;
    return js_str_dup_len(p, len);
}

char *js_path_resolve(const JSArray *parts, int8_t mode) {
    bool w = path_is_win32(mode);
    char sep = sep_char(w);
    char **items = parts ? (char **)parts->data : NULL;
    int64_t count = parts ? parts->length : 0;

    char *resolved = js_str_dup_len("", 0);
    bool resolved_abs = false;

    for (int64_t i = count - 1; i >= -1 && !resolved_abs; i--) {
        const char *part = (i >= 0) ? items[i] : get_cwd_str(w);
        if (!part || part[0] == '\0') continue;

        size_t plen = strlen(part);
        size_t rlen = strlen(resolved);
        char *combined = (char *)js_xmalloc(plen + 1 + rlen + 1);
        memcpy(combined, part, plen);
        size_t pos = plen;
        if (rlen > 0) {
            combined[pos++] = sep;
            memcpy(combined + pos, resolved, rlen);
            pos += rlen;
        }
        combined[pos] = '\0';
        resolved = js_str_dup_len(combined, pos);
        free(combined);
        resolved_abs = is_abs_str(part, w);
    }

    char *norm = normalize_core(resolved, w);
    return strip_trailing_sep(norm, w);
}

char *js_path_dirname(const char *p, int8_t mode) {
    bool w = path_is_win32(mode);
    if (!p || p[0] == '\0') return js_str_dup_len(".", 1);
    size_t len = strlen(p);
    size_t rlen = root_len(p, w);
    if (len == rlen) return js_str_dup_len(p, len);

    // Trim trailing separators
    size_t end = len;
    while (end > rlen && is_sep(p[end - 1], w)) end--;
    if (end == rlen) {
        return rlen > 0 ? js_str_dup_len(p, rlen) : js_str_dup_len(".", 1);
    }

    // Find last separator before final segment
    size_t i = end;
    while (i > rlen && !is_sep(p[i - 1], w)) i--;
    if (i == rlen) {
        return rlen > 0 ? js_str_dup_len(p, rlen) : js_str_dup_len(".", 1);
    }
    while (i > rlen && is_sep(p[i - 1], w)) i--;
    if (i == 0) return js_str_dup_len(w ? "\\" : "/", 1);
    return js_str_dup_len(p, i);
}

static void get_base_span(const char *p, bool w, size_t *out_start, size_t *out_end) {
    size_t len = p ? strlen(p) : 0;
    size_t rlen = root_len(p, w);
    size_t end = len;
    while (end > rlen && is_sep(p[end - 1], w)) end--;
    if (end <= rlen) {
        *out_start = end;
        *out_end = end;
        return;
    }
    size_t start = end;
    while (start > rlen && !is_sep(p[start - 1], w)) start--;
    *out_start = start;
    *out_end = end;
}

char *js_path_basename(const char *p, const char *suffix, int8_t mode) {
    bool w = path_is_win32(mode);
    if (!p || p[0] == '\0') return js_str_dup_len("", 0);
    size_t start = 0, end = 0;
    get_base_span(p, w, &start, &end);
    size_t blen = end - start;
    if (suffix && suffix[0] != '\0') {
        size_t slen = strlen(suffix);
        if (slen < blen && memcmp(p + end - slen, suffix, slen) == 0) {
            end -= slen;
        }
    }
    return dup_slice(p, start, end);
}

static size_t ext_offset_in_base(const char *p, size_t start, size_t end) {
    if (end <= start) return end;
    size_t blen = end - start;
    if (blen == 1 && p[start] == '.') return end;
    if (blen == 2 && p[start] == '.' && p[start + 1] == '.') return end;

    for (size_t i = end; i > start; i--) {
        if (p[i - 1] == '.') {
            if (i - 1 == start) return end; // leading dot only (e.g. ".gitignore")
            return i - 1;
        }
    }
    return end;
}

char *js_path_extname(const char *p, int8_t mode) {
    bool w = path_is_win32(mode);
    if (!p || p[0] == '\0') return js_str_dup_len("", 0);
    size_t start = 0, end = 0;
    get_base_span(p, w, &start, &end);
    size_t epos = ext_offset_in_base(p, start, end);
    return dup_slice(p, epos, end);
}

JSPathParts *js_path_parse(const char *p, int8_t mode) {
    bool w = path_is_win32(mode);
    JSPathParts *out = (JSPathParts *)js_alloc((int64_t)sizeof(JSPathParts));
    if (!p || p[0] == '\0') {
        const char *empty = js_str_dup_len("", 0);
        out->root = empty;
        out->dir = empty;
        out->base = empty;
        out->ext = empty;
        out->name = empty;
        return out;
    }

    size_t rlen = root_len(p, w);
    out->root = js_str_dup_len(p, rlen);

    size_t start = 0, end = 0;
    get_base_span(p, w, &start, &end);
    out->base = dup_slice(p, start, end);

    size_t epos = ext_offset_in_base(p, start, end);
    out->ext = dup_slice(p, epos, end);
    out->name = dup_slice(p, start, epos);

    if (start == 0) {
        out->dir = js_str_dup_len("", 0);
    } else if (start <= rlen) {
        out->dir = js_str_dup_len(p, rlen);
    } else {
        size_t d = start;
        while (d > rlen && is_sep(p[d - 1], w)) d--;
        out->dir = (d == 0) ? js_str_dup_len(p, rlen) : js_str_dup_len(p, d);
    }
    return out;
}

const char *js_path_part_root(const JSPathParts *pp) { return pp->root; }
const char *js_path_part_dir(const JSPathParts *pp) { return pp->dir; }
const char *js_path_part_base(const JSPathParts *pp) { return pp->base; }
const char *js_path_part_ext(const JSPathParts *pp) { return pp->ext; }
const char *js_path_part_name(const JSPathParts *pp) { return pp->name; }

char *js_path_format(
    const char *root,
    const char *dir,
    const char *base,
    const char *name,
    const char *ext,
    int8_t mode
) {
    bool w = path_is_win32(mode);
    const char *d = (dir && dir[0] != '\0') ? dir : (root ? root : "");
    char *b;
    if (base && base[0] != '\0') {
        b = js_str_dup_len(base, strlen(base));
    } else {
        const char *n = name ? name : "";
        const char *e = ext ? ext : "";
        b = js_string_concat(n, e);
    }
    if (d[0] == '\0') return b;
    size_t dlen = strlen(d);
    if (dlen > 0 && is_sep(d[dlen - 1], w)) {
        return js_string_concat(d, b);
    }
    if (root && strcmp(d, root) == 0) {
        return js_string_concat(d, b);
    }
    const char *sep = w ? "\\" : "/";
    return js_string_concat(js_string_concat(d, sep), b);
}

static char *resolve_single(const char *p, bool w) {
    JSArray *arr = js_array_new((int64_t)sizeof(char *), 1);
    char **slot = (char **)js_array_push_slot(arr);
    *slot = js_str_dup_len(p ? p : "", p ? strlen(p) : 0);
    return js_path_resolve(arr, w ? 1 : 0);
}

char *js_path_relative(const char *from, const char *to, int8_t mode) {
    bool w = path_is_win32(mode);
    char *f = resolve_single(from, w);
    char *t = resolve_single(to, w);
    size_t flen = strlen(f);
    size_t tlen = strlen(t);

    if (flen == tlen) {
        bool eq = true;
        for (size_t i = 0; i < flen; i++) {
            if (!char_eq(f[i], t[i], w)) { eq = false; break; }
        }
        if (eq) return js_str_dup_len("", 0);
    }

    size_t frlen = root_len(f, w);
    size_t trlen = root_len(t, w);
    if (w) {
        bool same_root = (frlen == trlen);
        for (size_t i = 0; same_root && i < frlen; i++) {
            if (!char_eq(f[i], t[i], true)) same_root = false;
        }
        if (!same_root) return t;
    }

    // Split after root into segments
    size_t f_cap = 16, f_cnt = 0;
    const char **f_s = (const char **)js_xmalloc(f_cap * sizeof(const char *));
    size_t *f_l = (size_t *)js_xmalloc(f_cap * sizeof(size_t));
    size_t pos = frlen;
    while (pos < flen) {
        while (pos < flen && is_sep(f[pos], w)) pos++;
        if (pos >= flen) break;
        size_t st = pos;
        while (pos < flen && !is_sep(f[pos], w)) pos++;
        if (f_cnt == f_cap) {
            f_cap *= 2;
            f_s = (const char **)js_xrealloc(f_s, f_cap * sizeof(const char *));
            f_l = (size_t *)js_xrealloc(f_l, f_cap * sizeof(size_t));
        }
        f_s[f_cnt] = f + st;
        f_l[f_cnt] = pos - st;
        f_cnt++;
    }

    size_t t_cap = 16, t_cnt = 0;
    const char **t_s = (const char **)js_xmalloc(t_cap * sizeof(const char *));
    size_t *t_l = (size_t *)js_xmalloc(t_cap * sizeof(size_t));
    pos = trlen;
    while (pos < tlen) {
        while (pos < tlen && is_sep(t[pos], w)) pos++;
        if (pos >= tlen) break;
        size_t st = pos;
        while (pos < tlen && !is_sep(t[pos], w)) pos++;
        if (t_cnt == t_cap) {
            t_cap *= 2;
            t_s = (const char **)js_xrealloc(t_s, t_cap * sizeof(const char *));
            t_l = (size_t *)js_xrealloc(t_l, t_cap * sizeof(size_t));
        }
        t_s[t_cnt] = t + st;
        t_l[t_cnt] = pos - st;
        t_cnt++;
    }

    size_t common = 0;
    while (common < f_cnt && common < t_cnt && f_l[common] == t_l[common]) {
        bool eq = true;
        for (size_t i = 0; i < f_l[common]; i++) {
            if (!char_eq(f_s[common][i], t_s[common][i], w)) { eq = false; break; }
        }
        if (!eq) break;
        common++;
    }

    char sep = sep_char(w);
    size_t out_cap = (f_cnt - common) * 3 + tlen + 4;
    char *out = (char *)js_xmalloc(out_cap);
    size_t opos = 0;
    for (size_t i = common; i < f_cnt; i++) {
        if (opos > 0) out[opos++] = sep;
        out[opos++] = '.';
        out[opos++] = '.';
    }
    for (size_t i = common; i < t_cnt; i++) {
        if (opos > 0) out[opos++] = sep;
        memcpy(out + opos, t_s[i], t_l[i]);
        opos += t_l[i];
    }

    free(f_s); free(f_l);
    free(t_s); free(t_l);
    char *res = js_str_dup_len(out, opos);
    free(out);
    return res;
}

char *js_path_to_namespaced_path(const char *p, int8_t mode) {
    bool w = path_is_win32(mode);
    if (!w || !p || p[0] == '\0') return js_str_dup_len(p ? p : "", p ? strlen(p) : 0);
    if (strlen(p) >= 4 && p[0] == '\\' && p[1] == '\\' && (p[2] == '?' || p[2] == '.') && p[3] == '\\') {
        return js_str_dup_len(p, strlen(p));
    }
    char *resolved = resolve_single(p, true);
    if (strlen(resolved) >= 2 && resolved[0] == '\\' && resolved[1] == '\\') {
        // UNC path -> \\?\UNC\server\share\...
        return js_string_concat("\\\\?\\UNC\\", resolved + 2);
    }
    return js_string_concat("\\\\?\\", resolved);
}

static bool glob_match(const char *p, size_t plen, size_t pi, const char *g, size_t glen, size_t gi, bool w) {
    while (gi < glen) {
        char c = g[gi];
        if (c == '{') {
            int depth = 1;
            size_t end = gi + 1;
            while (end < glen && depth > 0) {
                if (g[end] == '{') depth++;
                else if (g[end] == '}') depth--;
                end++;
            }
            if (depth == 0) {
                size_t alt_start = gi + 1;
                size_t close_pos = end - 1;
                int d = 0;
                for (size_t k = alt_start; k <= close_pos; k++) {
                    if (g[k] == '{') d++;
                    else if (g[k] == '}' && k < close_pos) d--;
                    else if ((g[k] == ',' && d == 0) || k == close_pos) {
                        size_t alen = k - alt_start;
                        size_t rest = glen - end;
                        char *sub = (char *)js_xmalloc(alen + rest + 1);
                        memcpy(sub, g + alt_start, alen);
                        memcpy(sub + alen, g + end, rest);
                        sub[alen + rest] = '\0';
                        bool ok = glob_match(p, plen, pi, sub, alen + rest, 0, w);
                        free(sub);
                        if (ok) return true;
                        alt_start = k + 1;
                    }
                }
                return false;
            }
        }
        if (c == '*') {
            if (gi + 1 < glen && g[gi + 1] == '*') {
                size_t next_gi = gi + 2;
                while (next_gi < glen && g[next_gi] == '*') next_gi++;
                bool skip_sep = (next_gi < glen && is_sep(g[next_gi], w));
                for (size_t k = pi; k <= plen; k++) {
                    if (glob_match(p, plen, k, g, glen, next_gi, w)) return true;
                    if (skip_sep && glob_match(p, plen, k, g, glen, next_gi + 1, w)) return true;
                }
                return false;
            }
            for (size_t k = pi; k <= plen; k++) {
                if (glob_match(p, plen, k, g, glen, gi + 1, w)) return true;
                if (k < plen && is_sep(p[k], w)) break;
            }
            return false;
        }
        if (pi >= plen) return false;
        if (c == '?') {
            if (is_sep(p[pi], w)) return false;
            pi++;
            gi++;
            continue;
        }
        if (c == '[') {
            size_t k = gi + 1;
            bool neg = false;
            if (k < glen && (g[k] == '!' || g[k] == '^')) { neg = true; k++; }
            bool matched = false;
            while (k < glen && g[k] != ']') {
                if (k + 2 < glen && g[k + 1] == '-' && g[k + 2] != ']') {
                    char lo = g[k], hi = g[k + 2];
                    if (p[pi] >= lo && p[pi] <= hi) matched = true;
                    k += 3;
                } else {
                    if (p[pi] == g[k]) matched = true;
                    k++;
                }
            }
            if (k < glen && g[k] == ']') {
                if (neg) matched = !matched;
                if (!matched || is_sep(p[pi], w)) return false;
                pi++;
                gi = k + 1;
                continue;
            }
        }
        if (is_sep(c, w) && is_sep(p[pi], w)) {
            pi++;
            gi++;
            continue;
        }
        if (p[pi] != c) return false;
        pi++;
        gi++;
    }
    return pi == plen;
}

bool js_path_matches_glob(const char *p, const char *pattern, int8_t mode) {
    if (!p || !pattern) return false;
    bool w = path_is_win32(mode);
    return glob_match(p, strlen(p), 0, pattern, strlen(pattern), 0, w);
}
