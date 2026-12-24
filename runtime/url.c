#include "runtime.h"

#include <ctype.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#ifdef _WIN32
#define JSC_URL_WIN32 1
#else
#define JSC_URL_WIN32 0
#endif

static int hex_val(char c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
}

static char *pct_decode(const char *s, size_t len, bool plus_as_space) {
    char *buf = (char *)malloc(len + 1);
    size_t o = 0;
    for (size_t i = 0; i < len; i++) {
        if (plus_as_space && s[i] == '+') {
            buf[o++] = ' ';
        } else if (s[i] == '%' && i + 2 < len) {
            int h1 = hex_val(s[i + 1]);
            int h2 = hex_val(s[i + 2]);
            if (h1 >= 0 && h2 >= 0) {
                buf[o++] = (char)((h1 << 4) | h2);
                i += 2;
            } else {
                buf[o++] = s[i];
            }
        } else {
            buf[o++] = s[i];
        }
    }
    buf[o] = '\0';
    char *out = js_str_dup_len(buf, o);
    free(buf);
    return out;
}

static char *pct_encode(const char *s, size_t len, bool is_path, bool is_form) {
    static const char hex[] = "0123456789ABCDEF";
    char *buf = (char *)malloc(len * 3 + 1);
    size_t o = 0;
    for (size_t i = 0; i < len; i++) {
        unsigned char c = (unsigned char)s[i];
        if (is_form && c == ' ') {
            buf[o++] = '+';
        } else if (
            isalnum(c) || c == '-' || c == '_' || c == '.' || c == '~' ||
            (is_path && (c == '/' || c == ':' || c == '@' || c == '!' || c == '$' || c == '&' || c == '\'' || c == '(' || c == ')' || c == '*' || c == '+' || c == ',' || c == ';' || c == '=')) ||
            (!is_form && !is_path && (c == '!' || c == '\'' || c == '(' || c == ')' || c == '*'))
        ) {
            buf[o++] = (char)c;
        } else {
            buf[o++] = '%';
            buf[o++] = hex[(c >> 4) & 0xF];
            buf[o++] = hex[c & 0xF];
        }
    }
    buf[o] = '\0';
    char *out = js_str_dup_len(buf, o);
    free(buf);
    return out;
}

static bool is_default_port(const char *proto, const char *port) {
    if (!proto || !port || port[0] == '\0') return true;
    if ((strcmp(proto, "http:") == 0 || strcmp(proto, "ws:") == 0) && strcmp(port, "80") == 0) return true;
    if ((strcmp(proto, "https:") == 0 || strcmp(proto, "wss:") == 0) && strcmp(port, "443") == 0) return true;
    if (strcmp(proto, "ftp:") == 0 && strcmp(port, "21") == 0) return true;
    return false;
}

static bool is_special_scheme(const char *proto) {
    return (
        strcmp(proto, "http:") == 0 ||
        strcmp(proto, "https:") == 0 ||
        strcmp(proto, "ws:") == 0 ||
        strcmp(proto, "wss:") == 0 ||
        strcmp(proto, "ftp:") == 0 ||
        strcmp(proto, "file:") == 0
    );
}

static bool is_valid_scheme_start(char c) {
    return isalpha((unsigned char)c);
}

static bool is_valid_scheme_char(char c) {
    return isalnum((unsigned char)c) || c == '+' || c == '-' || c == '.';
}

static char *to_lower_dup(const char *s, size_t len) {
    char *buf = (char *)malloc(len + 1);
    for (size_t i = 0; i < len; i++) {
        buf[i] = (char)tolower((unsigned char)s[i]);
    }
    buf[len] = '\0';
    char *out = js_str_dup_len(buf, len);
    free(buf);
    return out;
}

static char *remove_dot_segments(const char *path) {
    size_t len = strlen(path);
    if (len == 0) return js_str_dup_len("", 0);
    bool abs = (path[0] == '/');
    bool trailing = (len > 1 && path[len - 1] == '/');

    size_t cap = 16, count = 0;
    const char **segs = (const char **)malloc(cap * sizeof(const char *));
    size_t *slens = (size_t *)malloc(cap * sizeof(size_t));

    size_t i = 0;
    while (i < len) {
        while (i < len && path[i] == '/') i++;
        if (i >= len) break;
        size_t st = i;
        while (i < len && path[i] != '/') i++;
        size_t sl = i - st;
        if (sl == 1 && path[st] == '.') {
            if (i >= len) trailing = true;
            continue;
        }
        if (sl == 2 && path[st] == '.' && path[st + 1] == '.') {
            if (count > 0) count--;
            if (i >= len) trailing = true;
            continue;
        }
        if (count == cap) {
            cap *= 2;
            segs = (const char **)realloc(segs, cap * sizeof(const char *));
            slens = (size_t *)realloc(slens, cap * sizeof(size_t));
        }
        segs[count] = path + st;
        slens[count] = sl;
        count++;
    }

    size_t out_cap = len + 4;
    char *buf = (char *)malloc(out_cap);
    size_t o = 0;
    if (abs) buf[o++] = '/';
    for (size_t k = 0; k < count; k++) {
        if (k > 0) buf[o++] = '/';
        memcpy(buf + o, segs[k], slens[k]);
        o += slens[k];
    }
    if (trailing && (o == 0 || buf[o - 1] != '/')) buf[o++] = '/';
    buf[o] = '\0';
    free(segs);
    free(slens);
    char *out = js_str_dup_len(buf, o);
    free(buf);
    return out;
}

static char *build_href(const JSUrl *u) {
    void *sb = js_sb_new(128);
    js_sb_append(sb, u->protocol);
    if (is_special_scheme(u->protocol) || u->host[0] != '\0') {
        js_sb_append(sb, "//");
        if (u->username[0] != '\0' || u->password[0] != '\0') {
            js_sb_append(sb, u->username);
            if (u->password[0] != '\0') {
                js_sb_append(sb, ":");
                js_sb_append(sb, u->password);
            }
            js_sb_append(sb, "@");
        }
        js_sb_append(sb, u->host);
    }
    js_sb_append(sb, u->pathname);
    js_sb_append(sb, u->search);
    js_sb_append(sb, u->hash);
    return js_sb_finish(sb);
}

static char *build_origin(const JSUrl *u) {
    if (
        strcmp(u->protocol, "http:") == 0 ||
        strcmp(u->protocol, "https:") == 0 ||
        strcmp(u->protocol, "ws:") == 0 ||
        strcmp(u->protocol, "wss:") == 0 ||
        strcmp(u->protocol, "ftp:") == 0
    ) {
        return js_string_concat(js_string_concat(u->protocol, "//"), u->host);
    }
    return js_str_dup_len("null", 4);
}

static const char *empty_str(void) {
    return js_str_dup_len("", 0);
}

static JSUrl *parse_single_url(const char *input, bool allow_relative) {
    if (!input) return NULL;
    while (*input == ' ' || *input == '\t' || *input == '\r' || *input == '\n') input++;
    size_t len = strlen(input);
    while (len > 0 && (input[len - 1] == ' ' || input[len - 1] == '\t' || input[len - 1] == '\r' || input[len - 1] == '\n')) {
        len--;
    }

    // Find scheme
    size_t colon = 0;
    bool has_scheme = false;
    if (len > 0 && is_valid_scheme_start(input[0])) {
        size_t i = 1;
        while (i < len && is_valid_scheme_char(input[i])) i++;
        if (i < len && input[i] == ':') {
            has_scheme = true;
            colon = i;
        }
    }

    if (!has_scheme && !allow_relative) return NULL;

    JSUrl *u = (JSUrl *)js_alloc((int64_t)sizeof(JSUrl));
    u->protocol = empty_str();
    u->username = empty_str();
    u->password = empty_str();
    u->host = empty_str();
    u->hostname = empty_str();
    u->port = empty_str();
    u->pathname = empty_str();
    u->search = empty_str();
    u->hash = empty_str();

    size_t pos = 0;
    if (has_scheme) {
        char *low = to_lower_dup(input, colon);
        u->protocol = js_string_concat(low, ":");
        pos = colon + 1;
    }

    // Split hash
    size_t end = len;
    for (size_t i = pos; i < len; i++) {
        if (input[i] == '#') {
            u->hash = (i + 1 < len) ? js_str_dup_len(input + i, len - i) : empty_str();
            end = i;
            break;
        }
    }

    // Split query
    size_t qend = end;
    for (size_t i = pos; i < end; i++) {
        if (input[i] == '?') {
            u->search = (i + 1 < end) ? js_str_dup_len(input + i, end - i) : empty_str();
            qend = i;
            break;
        }
    }

    // Parse authority if "//"
    if (pos + 1 < qend && input[pos] == '/' && input[pos + 1] == '/') {
        pos += 2;
        size_t auth_end = pos;
        while (auth_end < qend && input[auth_end] != '/' && input[auth_end] != '\\') auth_end++;

        // Split userinfo@hostport
        size_t host_start = pos;
        for (size_t i = auth_end; i > pos; i--) {
            if (input[i - 1] == '@') {
                size_t ui_end = i - 1;
                size_t ui_colon = ui_end;
                for (size_t j = pos; j < ui_end; j++) {
                    if (input[j] == ':') { ui_colon = j; break; }
                }
                u->username = js_str_dup_len(input + pos, ui_colon - pos);
                if (ui_colon < ui_end) {
                    u->password = js_str_dup_len(input + ui_colon + 1, ui_end - ui_colon - 1);
                }
                host_start = i;
                break;
            }
        }

        // Split hostname:port (respect IPv6 [...])
        size_t port_colon = auth_end;
        if (host_start < auth_end && input[host_start] == '[') {
            size_t close_b = host_start + 1;
            while (close_b < auth_end && input[close_b] != ']') close_b++;
            if (close_b + 1 < auth_end && input[close_b + 1] == ':') {
                port_colon = close_b + 1;
            }
        } else {
            for (size_t i = auth_end; i > host_start; i--) {
                if (input[i - 1] == ':') {
                    port_colon = i - 1;
                    break;
                }
            }
        }

        u->hostname = to_lower_dup(input + host_start, port_colon - host_start);
        if (port_colon < auth_end && port_colon + 1 < auth_end) {
            char *raw_port = js_str_dup_len(input + port_colon + 1, auth_end - port_colon - 1);
            if (!is_default_port(u->protocol, raw_port)) {
                u->port = raw_port;
            }
        }
        u->host = u->port[0] != '\0'
            ? js_string_concat(js_string_concat(u->hostname, ":"), u->port)
            : u->hostname;
        pos = auth_end;
    }

    // Parse pathname
    if (pos < qend) {
        char *raw_path = js_str_dup_len(input + pos, qend - pos);
        if (is_special_scheme(u->protocol) || raw_path[0] == '/') {
            u->pathname = remove_dot_segments(raw_path);
        } else {
            u->pathname = raw_path;
        }
    } else if (has_scheme && is_special_scheme(u->protocol)) {
        u->pathname = js_str_dup_len("/", 1);
    }

    u->href = build_href(u);
    u->origin = build_origin(u);
    return u;
}

JSUrl *js_url_parse(const char *input, const char *base) {
    if (!base || base[0] == '\0') {
        JSUrl *u = parse_single_url(input, false);
        if (!u) js_throw(js_error_new_named("TypeError", "Invalid URL"));
        return u;
    }

    JSUrl *b = parse_single_url(base, false);
    if (!b) js_throw(js_error_new_named("TypeError", "Invalid base URL"));

    JSUrl *rel = parse_single_url(input, true);
    if (!rel) js_throw(js_error_new_named("TypeError", "Invalid URL"));

    // Input already has a scheme -> return it directly
    if (rel->protocol[0] != '\0') return rel;

    JSUrl *out = (JSUrl *)js_alloc((int64_t)sizeof(JSUrl));
    out->protocol = b->protocol;
    out->username = b->username;
    out->password = b->password;
    out->host = b->host;
    out->hostname = b->hostname;
    out->port = b->port;
    out->pathname = b->pathname;
    out->search = b->search;
    out->hash = rel->hash;

    if (rel->host[0] != '\0') {
        out->username = rel->username;
        out->password = rel->password;
        out->host = rel->host;
        out->hostname = rel->hostname;
        out->port = rel->port;
        out->pathname = rel->pathname[0] != '\0' ? rel->pathname : js_str_dup_len("/", 1);
        out->search = rel->search;
    } else if (rel->pathname[0] != '\0') {
        if (rel->pathname[0] == '/') {
            out->pathname = remove_dot_segments(rel->pathname);
        } else {
            // Resolve relative to base dirname
            const char *bp = b->pathname;
            const char *slash = strrchr(bp, '/');
            char *dir = slash ? js_str_dup_len(bp, (size_t)(slash - bp + 1)) : js_str_dup_len("/", 1);
            out->pathname = remove_dot_segments(js_string_concat(dir, rel->pathname));
        }
        out->search = rel->search;
    } else if (rel->search[0] != '\0') {
        out->search = rel->search;
    }

    out->href = build_href(out);
    out->origin = build_origin(out);
    return out;
}

const char *js_url_href(const JSUrl *u) { return u->href; }
const char *js_url_protocol(const JSUrl *u) { return u->protocol; }
const char *js_url_origin(const JSUrl *u) { return u->origin; }
const char *js_url_username(const JSUrl *u) { return u->username; }
const char *js_url_password(const JSUrl *u) { return u->password; }
const char *js_url_host(const JSUrl *u) { return u->host; }
const char *js_url_hostname(const JSUrl *u) { return u->hostname; }
const char *js_url_port(const JSUrl *u) { return u->port; }
const char *js_url_pathname(const JSUrl *u) { return u->pathname; }
const char *js_url_search(const JSUrl *u) { return u->search; }
const char *js_url_hash(const JSUrl *u) { return u->hash; }

char *js_url_resolve(const char *from, const char *to) {
    JSUrl *u = js_url_parse(to, from);
    return (char *)u->href;
}

char *js_url_format(
    const char *protocol,
    const char *username,
    const char *password,
    const char *host,
    const char *hostname,
    const char *port,
    const char *pathname,
    const char *search,
    const char *hash
) {
    JSUrl u;
    u.protocol = (protocol && protocol[0] != '\0')
        ? (protocol[strlen(protocol) - 1] == ':' ? protocol : js_string_concat(protocol, ":"))
        : "";
    u.username = username ? username : "";
    u.password = password ? password : "";
    if (host && host[0] != '\0') {
        u.host = host;
        u.hostname = hostname ? hostname : "";
        u.port = port ? port : "";
    } else if (hostname && hostname[0] != '\0') {
        u.hostname = hostname;
        u.port = port ? port : "";
        u.host = u.port[0] != '\0' ? js_string_concat(js_string_concat(hostname, ":"), u.port) : hostname;
    } else {
        u.host = "";
        u.hostname = "";
        u.port = "";
    }
    u.pathname = pathname ? pathname : "";
    if (search && search[0] != '\0') {
        u.search = search[0] == '?' ? search : js_string_concat("?", search);
    } else {
        u.search = "";
    }
    if (hash && hash[0] != '\0') {
        u.hash = hash[0] == '#' ? hash : js_string_concat("#", hash);
    } else {
        u.hash = "";
    }
    return build_href(&u);
}

char *js_url_file_url_to_path(const char *href) {
    JSUrl *u = js_url_parse(href, NULL);
    if (strcmp(u->protocol, "file:") != 0) {
        js_throw(js_error_new_named("TypeError", "The URL must be of scheme file"));
    }
    char *decoded = pct_decode(u->pathname, strlen(u->pathname), false);
    if (JSC_URL_WIN32) {
        if (strlen(decoded) >= 3 && decoded[0] == '/' && isalpha((unsigned char)decoded[1]) && decoded[2] == ':') {
            decoded = decoded + 1;
        }
        size_t len = strlen(decoded);
        char *buf = (char *)malloc(len + 1);
        for (size_t i = 0; i < len; i++) {
            buf[i] = decoded[i] == '/' ? '\\' : decoded[i];
        }
        buf[len] = '\0';
        char *out = js_str_dup_len(buf, len);
        free(buf);
        return out;
    }
    return decoded;
}

JSUrl *js_url_path_to_file_url(const char *p) {
    JSArray *arr = js_array_new_sized((int64_t)sizeof(char *), 1);
    ((char **)arr->data)[0] = js_str_dup_len(p ? p : "", p ? strlen(p) : 0);
    char *abs = js_path_resolve(arr, -1);
    size_t len = strlen(abs);
    char *norm = (char *)malloc(len + 2);
    size_t o = 0;
    if (JSC_URL_WIN32 && abs[0] != '\\' && abs[0] != '/') {
        norm[o++] = '/';
    }
    for (size_t i = 0; i < len; i++) {
        norm[o++] = abs[i] == '\\' ? '/' : abs[i];
    }
    norm[o] = '\0';
    char *enc = pct_encode(norm, o, true, false);
    free(norm);
    return js_url_parse(js_string_concat("file://", enc), NULL);
}

char *js_url_domain_to_ascii(const char *domain) {
    if (!domain) return js_str_dup_len("", 0);
    return to_lower_dup(domain, strlen(domain));
}

char *js_url_domain_to_unicode(const char *domain) {
    if (!domain) return js_str_dup_len("", 0);
    return to_lower_dup(domain, strlen(domain));
}

// URLSearchParams
JSUrlSearchParams *js_usp_new(const char *init) {
    JSUrlSearchParams *p = (JSUrlSearchParams *)js_alloc((int64_t)sizeof(JSUrlSearchParams));
    p->keys = js_array_new((int64_t)sizeof(char *), 8);
    p->vals = js_array_new((int64_t)sizeof(char *), 8);
    if (!init || init[0] == '\0') return p;

    const char *s = (init[0] == '?') ? init + 1 : init;
    size_t len = strlen(s);
    size_t pos = 0;
    while (pos < len) {
        size_t amp = pos;
        while (amp < len && s[amp] != '&') amp++;
        if (amp > pos) {
            size_t eq = pos;
            while (eq < amp && s[eq] != '=') eq++;
            char *k = pct_decode(s + pos, eq - pos, true);
            char *v = (eq < amp) ? pct_decode(s + eq + 1, amp - eq - 1, true) : js_str_dup_len("", 0);
            char **ks = (char **)js_array_push_slot(p->keys);
            char **vs = (char **)js_array_push_slot(p->vals);
            *ks = k;
            *vs = v;
        }
        pos = amp + 1;
    }
    return p;
}

void js_usp_append(JSUrlSearchParams *p, const char *key, const char *val) {
    char **ks = (char **)js_array_push_slot(p->keys);
    char **vs = (char **)js_array_push_slot(p->vals);
    *ks = js_str_dup_len(key ? key : "", key ? strlen(key) : 0);
    *vs = js_str_dup_len(val ? val : "", val ? strlen(val) : 0);
}

const char *js_usp_get(const JSUrlSearchParams *p, const char *key) {
    char **ks = (char **)p->keys->data;
    char **vs = (char **)p->vals->data;
    for (int64_t i = 0; i < p->keys->length; i++) {
        if (strcmp(ks[i], key) == 0) return vs[i];
    }
    return NULL;
}

bool js_usp_has(const JSUrlSearchParams *p, const char *key) {
    return js_usp_get(p, key) != NULL;
}

void js_usp_set(JSUrlSearchParams *p, const char *key, const char *val) {
    char **ks = (char **)p->keys->data;
    char **vs = (char **)p->vals->data;
    bool found = false;
    int64_t w = 0;
    for (int64_t i = 0; i < p->keys->length; i++) {
        if (strcmp(ks[i], key) == 0) {
            if (!found) {
                ks[w] = ks[i];
                vs[w] = js_str_dup_len(val ? val : "", val ? strlen(val) : 0);
                w++;
                found = true;
            }
        } else {
            ks[w] = ks[i];
            vs[w] = vs[i];
            w++;
        }
    }
    p->keys->length = w;
    p->vals->length = w;
    if (!found) js_usp_append(p, key, val);
}

void js_usp_delete(JSUrlSearchParams *p, const char *key) {
    char **ks = (char **)p->keys->data;
    char **vs = (char **)p->vals->data;
    int64_t w = 0;
    for (int64_t i = 0; i < p->keys->length; i++) {
        if (strcmp(ks[i], key) != 0) {
            ks[w] = ks[i];
            vs[w] = vs[i];
            w++;
        }
    }
    p->keys->length = w;
    p->vals->length = w;
}

double js_usp_size(const JSUrlSearchParams *p) {
    return (double)p->keys->length;
}

char *js_usp_to_string(const JSUrlSearchParams *p) {
    void *sb = js_sb_new(64);
    char **ks = (char **)p->keys->data;
    char **vs = (char **)p->vals->data;
    for (int64_t i = 0; i < p->keys->length; i++) {
        if (i > 0) js_sb_append(sb, "&");
        js_sb_append(sb, pct_encode(ks[i], strlen(ks[i]), false, true));
        js_sb_append(sb, "=");
        js_sb_append(sb, pct_encode(vs[i], strlen(vs[i]), false, true));
    }
    return js_sb_finish(sb);
}

// URLPattern (component matching with *, :param, and exact literals)
static bool pattern_match_str(const char *pat, size_t plen, size_t pi, const char *s, size_t slen, size_t si) {
    while (pi < plen) {
        char c = pat[pi];
        if (c == '*') {
            pi++;
            while (pi < plen && pat[pi] == '*') pi++;
            for (size_t k = si; k <= slen; k++) {
                if (pattern_match_str(pat, plen, pi, s, slen, k)) return true;
            }
            return false;
        }
        if (c == ':') {
            pi++;
            while (pi < plen && (isalnum((unsigned char)pat[pi]) || pat[pi] == '_')) pi++;
            if (si >= slen) return false;
            size_t k = si;
            while (k < slen && s[k] != '/' && s[k] != '?' && s[k] != '&' && s[k] != '#') {
                k++;
                if (pattern_match_str(pat, plen, pi, s, slen, k)) return true;
            }
            return false;
        }
        if (si >= slen || s[si] != c) return false;
        pi++;
        si++;
    }
    return si == slen;
}

static bool match_component(const char *pat, const char *val) {
    if (!pat || pat[0] == '\0' || strcmp(pat, "*") == 0) return true;
    const char *v = val ? val : "";
    return pattern_match_str(pat, strlen(pat), 0, v, strlen(v), 0);
}

JSUrlPattern *js_urlpat_new(
    const char *protocol,
    const char *hostname,
    const char *port,
    const char *pathname,
    const char *search,
    const char *hash
) {
    JSUrlPattern *p = (JSUrlPattern *)js_alloc((int64_t)sizeof(JSUrlPattern));
    p->protocol = (protocol && protocol[0] != '\0') ? js_str_dup_len(protocol, strlen(protocol)) : "*";
    p->hostname = (hostname && hostname[0] != '\0') ? js_str_dup_len(hostname, strlen(hostname)) : "*";
    p->port = (port && port[0] != '\0') ? js_str_dup_len(port, strlen(port)) : "*";
    p->pathname = (pathname && pathname[0] != '\0') ? js_str_dup_len(pathname, strlen(pathname)) : "*";
    p->search = (search && search[0] != '\0') ? js_str_dup_len(search, strlen(search)) : "*";
    p->hash = (hash && hash[0] != '\0') ? js_str_dup_len(hash, strlen(hash)) : "*";
    // Strip trailing ':' from protocol pattern if present
    size_t pl = strlen(p->protocol);
    if (pl > 1 && p->protocol[pl - 1] == ':') {
        p->protocol = js_str_dup_len(p->protocol, pl - 1);
    }
    return p;
}

bool js_urlpat_test(const JSUrlPattern *p, const char *input, const char *base) {
    JSUrl *u = parse_single_url(input, base && base[0] != '\0');
    if (!u) return false;
    if (base && base[0] != '\0' && u->protocol[0] == '\0') {
        u = js_url_parse(input, base);
    }
    const char *proto = u->protocol;
    size_t pl = strlen(proto);
    char *proto_no_colon = (pl > 0 && proto[pl - 1] == ':') ? js_str_dup_len(proto, pl - 1) : (char *)proto;
    const char *search = (u->search[0] == '?') ? u->search + 1 : u->search;
    const char *hash = (u->hash[0] == '#') ? u->hash + 1 : u->hash;
    const char *ps = (p->search[0] == '?') ? p->search + 1 : p->search;
    const char *ph = (p->hash[0] == '#') ? p->hash + 1 : p->hash;
    return (
        match_component(p->protocol, proto_no_colon) &&
        match_component(p->hostname, u->hostname) &&
        match_component(p->port, u->port) &&
        match_component(p->pathname, u->pathname) &&
        match_component(ps, search) &&
        match_component(ph, hash)
    );
}
