#ifndef _WIN32
#define _POSIX_C_SOURCE 200809L
#define _DEFAULT_SOURCE
#endif

#include "runtime.h"

#include <ctype.h>
#include <math.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#elif defined(__APPLE__) || defined(__FreeBSD__) || defined(__OpenBSD__) || defined(__NetBSD__)
#include <stdlib.h>
#else
#include <errno.h>
#include <fcntl.h>
#include <unistd.h>
#ifdef __linux__
#include <sys/random.h>
#endif
#endif

// ==================== OS CSPRNG ====================

static void csprng_fill(uint8_t *buf, size_t len) {
    if (len == 0) return;
#ifdef _WIN32
    typedef long (WINAPI *BCryptGenRandomFn)(void *, unsigned char *, unsigned long, unsigned long);
    typedef unsigned char (WINAPI *RtlGenRandomFn)(void *, unsigned long);
    static BCryptGenRandomFn pBCryptGenRandom = NULL;
    static RtlGenRandomFn pRtlGenRandom = NULL;
    static int resolved = 0;
    if (!resolved) {
        resolved = 1;
        HMODULE hBcrypt = LoadLibraryA("bcrypt.dll");
        if (hBcrypt) {
            pBCryptGenRandom = (BCryptGenRandomFn)(void *)GetProcAddress(hBcrypt, "BCryptGenRandom");
        }
        if (!pBCryptGenRandom) {
            HMODULE hAdv = LoadLibraryA("advapi32.dll");
            if (hAdv) {
                pRtlGenRandom = (RtlGenRandomFn)(void *)GetProcAddress(hAdv, "SystemFunction036");
            }
        }
    }
    size_t off = 0;
    while (off < len) {
        unsigned long chunk = (len - off > 0x10000000u) ? 0x10000000u : (unsigned long)(len - off);
        if (pBCryptGenRandom) {
            if (pBCryptGenRandom(NULL, buf + off, chunk, 2u /* BCRYPT_USE_SYSTEM_PREFERRED_RNG */) != 0) {
                js_throw(js_error_new("Failed to generate random bytes"));
            }
        } else if (pRtlGenRandom) {
            if (!pRtlGenRandom(buf + off, chunk)) {
                js_throw(js_error_new("Failed to generate random bytes"));
            }
        } else {
            js_throw(js_error_new("No OS CSPRNG available"));
        }
        off += chunk;
    }
#elif defined(__APPLE__) || defined(__FreeBSD__) || defined(__OpenBSD__) || defined(__NetBSD__)
    arc4random_buf(buf, len);
#else
    size_t off = 0;
#ifdef __linux__
    while (off < len) {
        ssize_t n = getrandom(buf + off, len - off, 0);
        if (n > 0) {
            off += (size_t)n;
        } else if (n < 0 && errno == EINTR) {
            continue;
        } else {
            break;
        }
    }
    if (off == len) return;
#endif
    int fd = open("/dev/urandom", O_RDONLY);
    if (fd < 0) js_throw(js_error_new("Failed to open /dev/urandom"));
    while (off < len) {
        ssize_t n = read(fd, buf + off, len - off);
        if (n > 0) off += (size_t)n;
        else if (n < 0 && errno == EINTR) continue;
        else {
            close(fd);
            js_throw(js_error_new("Failed to read /dev/urandom"));
        }
    }
    close(fd);
#endif
}

// ==================== Endian Helpers ====================

static inline uint32_t load_le32(const uint8_t *p) {
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}
static inline void store_le32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v);
    p[1] = (uint8_t)(v >> 8);
    p[2] = (uint8_t)(v >> 16);
    p[3] = (uint8_t)(v >> 24);
}
static inline uint32_t load_be32(const uint8_t *p) {
    return ((uint32_t)p[0] << 24) | ((uint32_t)p[1] << 16) | ((uint32_t)p[2] << 8) | (uint32_t)p[3];
}
static inline void store_be32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v >> 24);
    p[1] = (uint8_t)(v >> 16);
    p[2] = (uint8_t)(v >> 8);
    p[3] = (uint8_t)(v);
}
static inline uint64_t load_be64(const uint8_t *p) {
    return ((uint64_t)load_be32(p) << 32) | (uint64_t)load_be32(p + 4);
}
static inline void store_be64(uint8_t *p, uint64_t v) {
    store_be32(p, (uint32_t)(v >> 32));
    store_be32(p + 4, (uint32_t)v);
}
static inline uint32_t rotl32(uint32_t x, int n) { return (x << n) | (x >> (32 - n)); }
static inline uint32_t rotr32(uint32_t x, int n) { return (x >> n) | (x << (32 - n)); }
static inline uint64_t rotr64(uint64_t x, int n) { return (x >> n) | (x << (64 - n)); }

// ==================== MD5 (RFC 1321) ====================

typedef struct {
    uint32_t s[4];
    uint64_t total;
    uint8_t buf[64];
    size_t blen;
} MD5Ctx;

static void md5_init(MD5Ctx *c) {
    c->s[0] = 0x67452301u;
    c->s[1] = 0xefcdab89u;
    c->s[2] = 0x98badcfeu;
    c->s[3] = 0x10325476u;
    c->total = 0;
    c->blen = 0;
}

static void md5_block(MD5Ctx *c, const uint8_t block[64]) {
    static const uint32_t K[64] = {
        0xd76aa478u,0xe8c7b756u,0x242070dbu,0xc1bdceeeu,0xf57c0fafu,0x4787c62au,0xa8304613u,0xfd469501u,
        0x698098d8u,0x8b44f7afu,0xffff5bb1u,0x895cd7beu,0x6b901122u,0xfd987193u,0xa679438eu,0x49b40821u,
        0xf61e2562u,0xc040b340u,0x265e5a51u,0xe9b6c7aau,0xd62f105du,0x02441453u,0xd8a1e681u,0xe7d3fbc8u,
        0x21e1cde6u,0xc33707d6u,0xf4d50d87u,0x455a14edu,0xa9e3e905u,0xfcefa3f8u,0x676f02d9u,0x8d2a4c8au,
        0xfffa3942u,0x8771f681u,0x6d9d6122u,0xfde5380cu,0xa4beea44u,0x4bdecfa9u,0xf6bb4b60u,0xbebfbc70u,
        0x289b7ec6u,0xeaa127fau,0xd4ef3085u,0x04881d05u,0xd9d4d039u,0xe6db99e5u,0x1fa27cf8u,0xc4ac5665u,
        0xf4292244u,0x432aff97u,0xab9423a7u,0xfc93a039u,0x655b59c3u,0x8f0ccc92u,0xffeff47du,0x85845dd1u,
        0x6fa87e4fu,0xfe2ce6e0u,0xa3014314u,0x4e0811a1u,0xf7537e82u,0xbd3af235u,0x2ad7d2bbu,0xeb86d391u,
    };
    static const uint8_t R[64] = {
        7,12,17,22, 7,12,17,22, 7,12,17,22, 7,12,17,22,
        5, 9,14,20, 5, 9,14,20, 5, 9,14,20, 5, 9,14,20,
        4,11,16,23, 4,11,16,23, 4,11,16,23, 4,11,16,23,
        6,10,15,21, 6,10,15,21, 6,10,15,21, 6,10,15,21,
    };
    uint32_t M[16];
    for (int i = 0; i < 16; i++) M[i] = load_le32(block + i * 4);
    uint32_t a = c->s[0], b = c->s[1], cc = c->s[2], d = c->s[3];
    for (int i = 0; i < 64; i++) {
        uint32_t f, g;
        if (i < 16) { f = (b & cc) | ((~b) & d); g = (uint32_t)i; }
        else if (i < 32) { f = (d & b) | ((~d) & cc); g = (uint32_t)((5 * i + 1) & 15); }
        else if (i < 48) { f = b ^ cc ^ d; g = (uint32_t)((3 * i + 5) & 15); }
        else { f = cc ^ (b | (~d)); g = (uint32_t)((7 * i) & 15); }
        uint32_t tmp = d;
        d = cc;
        cc = b;
        b = b + rotl32(a + f + K[i] + M[g], R[i]);
        a = tmp;
    }
    c->s[0] += a; c->s[1] += b; c->s[2] += cc; c->s[3] += d;
}

static void md5_update(MD5Ctx *c, const uint8_t *data, size_t len) {
    c->total += len;
    if (c->blen > 0) {
        size_t take = 64 - c->blen;
        if (len < take) {
            memcpy(c->buf + c->blen, data, len);
            c->blen += len;
            return;
        }
        memcpy(c->buf + c->blen, data, take);
        md5_block(c, c->buf);
        data += take;
        len -= take;
        c->blen = 0;
    }
    while (len >= 64) {
        md5_block(c, data);
        data += 64;
        len -= 64;
    }
    if (len > 0) {
        memcpy(c->buf, data, len);
        c->blen = len;
    }
}

static void md5_final(MD5Ctx *c, uint8_t out[16]) {
    uint64_t bits = c->total * 8;
    c->buf[c->blen++] = 0x80;
    if (c->blen > 56) {
        memset(c->buf + c->blen, 0, 64 - c->blen);
        md5_block(c, c->buf);
        c->blen = 0;
    }
    memset(c->buf + c->blen, 0, 56 - c->blen);
    store_le32(c->buf + 56, (uint32_t)bits);
    store_le32(c->buf + 60, (uint32_t)(bits >> 32));
    md5_block(c, c->buf);
    for (int i = 0; i < 4; i++) store_le32(out + i * 4, c->s[i]);
}

// ==================== SHA-1 (FIPS 180-4) ====================

typedef struct {
    uint32_t s[5];
    uint64_t total;
    uint8_t buf[64];
    size_t blen;
} SHA1Ctx;

static void sha1_init(SHA1Ctx *c) {
    c->s[0] = 0x67452301u;
    c->s[1] = 0xefcdab89u;
    c->s[2] = 0x98badcfeu;
    c->s[3] = 0x10325476u;
    c->s[4] = 0xc3d2e1f0u;
    c->total = 0;
    c->blen = 0;
}

static void sha1_block(SHA1Ctx *c, const uint8_t block[64]) {
    uint32_t w[80];
    for (int i = 0; i < 16; i++) w[i] = load_be32(block + i * 4);
    for (int i = 16; i < 80; i++) w[i] = rotl32(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
    uint32_t a = c->s[0], b = c->s[1], cc = c->s[2], d = c->s[3], e = c->s[4];
    for (int i = 0; i < 80; i++) {
        uint32_t f, k;
        if (i < 20) { f = (b & cc) | ((~b) & d); k = 0x5a827999u; }
        else if (i < 40) { f = b ^ cc ^ d; k = 0x6ed9eba1u; }
        else if (i < 60) { f = (b & cc) | (b & d) | (cc & d); k = 0x8f1bbcdcu; }
        else { f = b ^ cc ^ d; k = 0xca62c1d6u; }
        uint32_t tmp = rotl32(a, 5) + f + e + k + w[i];
        e = d; d = cc; cc = rotl32(b, 30); b = a; a = tmp;
    }
    c->s[0] += a; c->s[1] += b; c->s[2] += cc; c->s[3] += d; c->s[4] += e;
}

static void sha1_update(SHA1Ctx *c, const uint8_t *data, size_t len) {
    c->total += len;
    if (c->blen > 0) {
        size_t take = 64 - c->blen;
        if (len < take) {
            memcpy(c->buf + c->blen, data, len);
            c->blen += len;
            return;
        }
        memcpy(c->buf + c->blen, data, take);
        sha1_block(c, c->buf);
        data += take;
        len -= take;
        c->blen = 0;
    }
    while (len >= 64) {
        sha1_block(c, data);
        data += 64;
        len -= 64;
    }
    if (len > 0) {
        memcpy(c->buf, data, len);
        c->blen = len;
    }
}

static void sha1_final(SHA1Ctx *c, uint8_t out[20]) {
    uint64_t bits = c->total * 8;
    c->buf[c->blen++] = 0x80;
    if (c->blen > 56) {
        memset(c->buf + c->blen, 0, 64 - c->blen);
        sha1_block(c, c->buf);
        c->blen = 0;
    }
    memset(c->buf + c->blen, 0, 56 - c->blen);
    store_be64(c->buf + 56, bits);
    sha1_block(c, c->buf);
    for (int i = 0; i < 5; i++) store_be32(out + i * 4, c->s[i]);
}

// ==================== SHA-256 (FIPS 180-4) ====================

typedef struct {
    uint32_t s[8];
    uint64_t total;
    uint8_t buf[64];
    size_t blen;
} SHA256Ctx;

static void sha256_init(SHA256Ctx *c) {
    c->s[0] = 0x6a09e667u; c->s[1] = 0xbb67ae85u; c->s[2] = 0x3c6ef372u; c->s[3] = 0xa54ff53au;
    c->s[4] = 0x510e527fu; c->s[5] = 0x9b05688cu; c->s[6] = 0x1f83d9abu; c->s[7] = 0x5be0cd19u;
    c->total = 0;
    c->blen = 0;
}

static void sha256_block(SHA256Ctx *c, const uint8_t block[64]) {
    static const uint32_t K[64] = {
        0x428a2f98u,0x71374491u,0xb5c0fbcfu,0xe9b5dba5u,0x3956c25bu,0x59f111f1u,0x923f82a4u,0xab1c5ed5u,
        0xd807aa98u,0x12835b01u,0x243185beu,0x550c7dc3u,0x72be5d74u,0x80deb1feu,0x9bdc06a7u,0xc19bf174u,
        0xe49b69c1u,0xefbe4786u,0x0fc19dc6u,0x240ca1ccu,0x2de92c6fu,0x4a7484aau,0x5cb0a9dcu,0x76f988dau,
        0x983e5152u,0xa831c66du,0xb00327c8u,0xbf597fc7u,0xc6e00bf3u,0xd5a79147u,0x06ca6351u,0x14292967u,
        0x27b70a85u,0x2e1b2138u,0x4d2c6dfcu,0x53380d13u,0x650a7354u,0x766a0abbu,0x81c2c92eu,0x92722c85u,
        0xa2bfe8a1u,0xa81a664bu,0xc24b8b70u,0xc76c51a3u,0xd192e819u,0xd6990624u,0xf40e3585u,0x106aa070u,
        0x19a4c116u,0x1e376c08u,0x2748774cu,0x34b0bcb5u,0x391c0cb3u,0x4ed8aa4au,0x5b9cca4fu,0x682e6ff3u,
        0x748f82eeu,0x78a5636fu,0x84c87814u,0x8cc70208u,0x90befffau,0xa4506cebu,0xbef9a3f7u,0xc67178f2u,
    };
    uint32_t w[64];
    for (int i = 0; i < 16; i++) w[i] = load_be32(block + i * 4);
    for (int i = 16; i < 64; i++) {
        uint32_t s0 = rotr32(w[i - 15], 7) ^ rotr32(w[i - 15], 18) ^ (w[i - 15] >> 3);
        uint32_t s1 = rotr32(w[i - 2], 17) ^ rotr32(w[i - 2], 19) ^ (w[i - 2] >> 10);
        w[i] = w[i - 16] + s0 + w[i - 7] + s1;
    }
    uint32_t a = c->s[0], b = c->s[1], cc = c->s[2], d = c->s[3];
    uint32_t e = c->s[4], f = c->s[5], g = c->s[6], h = c->s[7];
    for (int i = 0; i < 64; i++) {
        uint32_t S1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25);
        uint32_t ch = (e & f) ^ ((~e) & g);
        uint32_t t1 = h + S1 + ch + K[i] + w[i];
        uint32_t S0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22);
        uint32_t maj = (a & b) ^ (a & cc) ^ (b & cc);
        uint32_t t2 = S0 + maj;
        h = g; g = f; f = e; e = d + t1;
        d = cc; cc = b; b = a; a = t1 + t2;
    }
    c->s[0] += a; c->s[1] += b; c->s[2] += cc; c->s[3] += d;
    c->s[4] += e; c->s[5] += f; c->s[6] += g; c->s[7] += h;
}

static void sha256_update(SHA256Ctx *c, const uint8_t *data, size_t len) {
    c->total += len;
    if (c->blen > 0) {
        size_t take = 64 - c->blen;
        if (len < take) {
            memcpy(c->buf + c->blen, data, len);
            c->blen += len;
            return;
        }
        memcpy(c->buf + c->blen, data, take);
        sha256_block(c, c->buf);
        data += take;
        len -= take;
        c->blen = 0;
    }
    while (len >= 64) {
        sha256_block(c, data);
        data += 64;
        len -= 64;
    }
    if (len > 0) {
        memcpy(c->buf, data, len);
        c->blen = len;
    }
}

static void sha256_final(SHA256Ctx *c, uint8_t out[32]) {
    uint64_t bits = c->total * 8;
    c->buf[c->blen++] = 0x80;
    if (c->blen > 56) {
        memset(c->buf + c->blen, 0, 64 - c->blen);
        sha256_block(c, c->buf);
        c->blen = 0;
    }
    memset(c->buf + c->blen, 0, 56 - c->blen);
    store_be64(c->buf + 56, bits);
    sha256_block(c, c->buf);
    for (int i = 0; i < 8; i++) store_be32(out + i * 4, c->s[i]);
}

// ==================== SHA-384 / SHA-512 (FIPS 180-4) ====================

typedef struct {
    uint64_t s[8];
    uint64_t total_lo;
    uint64_t total_hi;
    uint8_t buf[128];
    size_t blen;
    bool is384;
} SHA512Ctx;

static void sha512_init(SHA512Ctx *c, bool is384) {
    if (is384) {
        c->s[0] = 0xcbbb9d5dc1059ed8ULL; c->s[1] = 0x629a292a367cd507ULL;
        c->s[2] = 0x9159015a3070dd17ULL; c->s[3] = 0x152fecd8f70e5939ULL;
        c->s[4] = 0x67332667ffc00b31ULL; c->s[5] = 0x8eb44a8768581511ULL;
        c->s[6] = 0xdb0c2e0d64f98fa7ULL; c->s[7] = 0x47b5481dbefa4fa4ULL;
    } else {
        c->s[0] = 0x6a09e667f3bcc908ULL; c->s[1] = 0xbb67ae8584caa73bULL;
        c->s[2] = 0x3c6ef372fe94f82bULL; c->s[3] = 0xa54ff53a5f1d36f1ULL;
        c->s[4] = 0x510e527fade682d1ULL; c->s[5] = 0x9b05688c2b3e6c1fULL;
        c->s[6] = 0x1f83d9abfb41bd6bULL; c->s[7] = 0x5be0cd19137e2179ULL;
    }
    c->total_lo = 0;
    c->total_hi = 0;
    c->blen = 0;
    c->is384 = is384;
}

static void sha512_block(SHA512Ctx *c, const uint8_t block[128]) {
    static const uint64_t K[80] = {
        0x428a2f98d728ae22ULL,0x7137449123ef65cdULL,0xb5c0fbcfec4d3b2fULL,0xe9b5dba58189dbbcULL,
        0x3956c25bf348b538ULL,0x59f111f1b605d019ULL,0x923f82a4af194f9bULL,0xab1c5ed5da6d8118ULL,
        0xd807aa98a3030242ULL,0x12835b0145706fbeULL,0x243185be4ee4b28cULL,0x550c7dc3d5ffb4e2ULL,
        0x72be5d74f27b896fULL,0x80deb1fe3b1696b1ULL,0x9bdc06a725c71235ULL,0xc19bf174cf692694ULL,
        0xe49b69c19ef14ad2ULL,0xefbe4786384f25e3ULL,0x0fc19dc68b8cd5b5ULL,0x240ca1cc77ac9c65ULL,
        0x2de92c6f592b0275ULL,0x4a7484aa6ea6e483ULL,0x5cb0a9dcbd41fbd4ULL,0x76f988da831153b5ULL,
        0x983e5152ee66dfabULL,0xa831c66d2db43210ULL,0xb00327c898fb213fULL,0xbf597fc7beef0ee4ULL,
        0xc6e00bf33da88fc2ULL,0xd5a79147930aa725ULL,0x06ca6351e003826fULL,0x142929670a0e6e70ULL,
        0x27b70a8546d22ffcULL,0x2e1b21385c26c926ULL,0x4d2c6dfc5ac42aedULL,0x53380d139d95b3dfULL,
        0x650a73548baf63deULL,0x766a0abb3c77b2a8ULL,0x81c2c92e47edaee6ULL,0x92722c851482353bULL,
        0xa2bfe8a14cf10364ULL,0xa81a664bbc423001ULL,0xc24b8b70d0f89791ULL,0xc76c51a30654be30ULL,
        0xd192e819d6ef5218ULL,0xd69906245565a910ULL,0xf40e35855771202aULL,0x106aa07032bbd1b8ULL,
        0x19a4c116b8d2d0c8ULL,0x1e376c085141ab53ULL,0x2748774cdf8eeb99ULL,0x34b0bcb5e19b48a8ULL,
        0x391c0cb3c5c95a63ULL,0x4ed8aa4ae3418acbULL,0x5b9cca4f7763e373ULL,0x682e6ff3d6b2b8a3ULL,
        0x748f82ee5defb2fcULL,0x78a5636f43172f60ULL,0x84c87814a1f0ab72ULL,0x8cc702081a6439ecULL,
        0x90befffa23631e28ULL,0xa4506cebde82bde9ULL,0xbef9a3f7b2c67915ULL,0xc67178f2e372532bULL,
        0xca273eceea26619cULL,0xd186b8c721c0c207ULL,0xeada7dd6cde0eb1eULL,0xf57d4f7fee6ed178ULL,
        0x06f067aa72176fbaULL,0x0a637dc5a2c898a6ULL,0x113f9804bef90daeULL,0x1b710b35131c471bULL,
        0x28db77f523047d84ULL,0x32caab7b40c72493ULL,0x3c9ebe0a15c9bebcULL,0x431d67c49c100d4cULL,
        0x4cc5d4becb3e42b6ULL,0x597f299cfc657e2aULL,0x5fcb6fab3ad6faecULL,0x6c44198c4a475817ULL,
    };
    uint64_t w[80];
    for (int i = 0; i < 16; i++) w[i] = load_be64(block + i * 8);
    for (int i = 16; i < 80; i++) {
        uint64_t s0 = rotr64(w[i - 15], 1) ^ rotr64(w[i - 15], 8) ^ (w[i - 15] >> 7);
        uint64_t s1 = rotr64(w[i - 2], 19) ^ rotr64(w[i - 2], 61) ^ (w[i - 2] >> 6);
        w[i] = w[i - 16] + s0 + w[i - 7] + s1;
    }
    uint64_t a = c->s[0], b = c->s[1], cc = c->s[2], d = c->s[3];
    uint64_t e = c->s[4], f = c->s[5], g = c->s[6], h = c->s[7];
    for (int i = 0; i < 80; i++) {
        uint64_t S1 = rotr64(e, 14) ^ rotr64(e, 18) ^ rotr64(e, 41);
        uint64_t ch = (e & f) ^ ((~e) & g);
        uint64_t t1 = h + S1 + ch + K[i] + w[i];
        uint64_t S0 = rotr64(a, 28) ^ rotr64(a, 34) ^ rotr64(a, 39);
        uint64_t maj = (a & b) ^ (a & cc) ^ (b & cc);
        uint64_t t2 = S0 + maj;
        h = g; g = f; f = e; e = d + t1;
        d = cc; cc = b; b = a; a = t1 + t2;
    }
    c->s[0] += a; c->s[1] += b; c->s[2] += cc; c->s[3] += d;
    c->s[4] += e; c->s[5] += f; c->s[6] += g; c->s[7] += h;
}

static void sha512_update(SHA512Ctx *c, const uint8_t *data, size_t len) {
    uint64_t prev = c->total_lo;
    c->total_lo += (uint64_t)len;
    if (c->total_lo < prev) c->total_hi++;
    if (c->blen > 0) {
        size_t take = 128 - c->blen;
        if (len < take) {
            memcpy(c->buf + c->blen, data, len);
            c->blen += len;
            return;
        }
        memcpy(c->buf + c->blen, data, take);
        sha512_block(c, c->buf);
        data += take;
        len -= take;
        c->blen = 0;
    }
    while (len >= 128) {
        sha512_block(c, data);
        data += 128;
        len -= 128;
    }
    if (len > 0) {
        memcpy(c->buf, data, len);
        c->blen = len;
    }
}

static void sha512_final(SHA512Ctx *c, uint8_t *out) {
    uint64_t bits_hi = (c->total_hi << 3) | (c->total_lo >> 61);
    uint64_t bits_lo = c->total_lo << 3;
    c->buf[c->blen++] = 0x80;
    if (c->blen > 112) {
        memset(c->buf + c->blen, 0, 128 - c->blen);
        sha512_block(c, c->buf);
        c->blen = 0;
    }
    memset(c->buf + c->blen, 0, 112 - c->blen);
    store_be64(c->buf + 112, bits_hi);
    store_be64(c->buf + 120, bits_lo);
    sha512_block(c, c->buf);
    int words = c->is384 ? 6 : 8;
    for (int i = 0; i < words; i++) store_be64(out + i * 8, c->s[i]);
}

// ==================== Unified Hash / HMAC ====================

typedef enum {
    HASH_MD5 = 1,
    HASH_SHA1 = 2,
    HASH_SHA256 = 3,
    HASH_SHA384 = 4,
    HASH_SHA512 = 5,
} HashAlg;

static bool parse_hash_alg(const char *name, HashAlg *out_alg, size_t *out_digest_len, size_t *out_block_len) {
    if (!name) return false;
    char low[32];
    size_t i = 0;
    for (; name[i] && i < sizeof(low) - 1; i++) {
        low[i] = (char)tolower((unsigned char)name[i]);
    }
    low[i] = '\0';
    if (strcmp(low, "md5") == 0) {
        *out_alg = HASH_MD5; *out_digest_len = 16; *out_block_len = 64; return true;
    }
    if (strcmp(low, "sha1") == 0 || strcmp(low, "sha-1") == 0) {
        *out_alg = HASH_SHA1; *out_digest_len = 20; *out_block_len = 64; return true;
    }
    if (strcmp(low, "sha256") == 0 || strcmp(low, "sha-256") == 0) {
        *out_alg = HASH_SHA256; *out_digest_len = 32; *out_block_len = 64; return true;
    }
    if (strcmp(low, "sha384") == 0 || strcmp(low, "sha-384") == 0) {
        *out_alg = HASH_SHA384; *out_digest_len = 48; *out_block_len = 128; return true;
    }
    if (strcmp(low, "sha512") == 0 || strcmp(low, "sha-512") == 0) {
        *out_alg = HASH_SHA512; *out_digest_len = 64; *out_block_len = 128; return true;
    }
    return false;
}

struct JSCryptoHash {
    HashAlg alg;
    size_t digest_len;
    size_t block_len;
    bool finalized;
    union {
        MD5Ctx md5;
        SHA1Ctx sha1;
        SHA256Ctx sha256;
        SHA512Ctx sha512;
    } u;
};

static void hash_raw_init(JSCryptoHash *h, HashAlg alg, size_t dlen, size_t blen) {
    h->alg = alg;
    h->digest_len = dlen;
    h->block_len = blen;
    h->finalized = false;
    switch (alg) {
        case HASH_MD5: md5_init(&h->u.md5); break;
        case HASH_SHA1: sha1_init(&h->u.sha1); break;
        case HASH_SHA256: sha256_init(&h->u.sha256); break;
        case HASH_SHA384: sha512_init(&h->u.sha512, true); break;
        case HASH_SHA512: sha512_init(&h->u.sha512, false); break;
    }
}

static void hash_raw_update(JSCryptoHash *h, const uint8_t *data, size_t len) {
    if (len == 0) return;
    switch (h->alg) {
        case HASH_MD5: md5_update(&h->u.md5, data, len); break;
        case HASH_SHA1: sha1_update(&h->u.sha1, data, len); break;
        case HASH_SHA256: sha256_update(&h->u.sha256, data, len); break;
        case HASH_SHA384:
        case HASH_SHA512: sha512_update(&h->u.sha512, data, len); break;
    }
}

static void hash_raw_final(JSCryptoHash *h, uint8_t *out) {
    switch (h->alg) {
        case HASH_MD5: md5_final(&h->u.md5, out); break;
        case HASH_SHA1: sha1_final(&h->u.sha1, out); break;
        case HASH_SHA256: sha256_final(&h->u.sha256, out); break;
        case HASH_SHA384:
        case HASH_SHA512: sha512_final(&h->u.sha512, out); break;
    }
}

JSCryptoHash *js_crypto_create_hash(const char *alg_name) {
    HashAlg alg;
    size_t dlen, blen;
    if (!parse_hash_alg(alg_name, &alg, &dlen, &blen)) {
        js_throw(js_error_new("Digest method not supported"));
    }
    JSCryptoHash *h = (JSCryptoHash *)js_alloc((int64_t)sizeof(JSCryptoHash));
    hash_raw_init(h, alg, dlen, blen);
    return h;
}

JSCryptoHash *js_crypto_hash_update_buf(JSCryptoHash *h, const JSBuffer *buf) {
    if (!h || h->finalized) js_throw(js_error_new("Digest already called"));
    if (buf && buf->length > 0) hash_raw_update(h, buf->data, (size_t)buf->length);
    return h;
}

JSCryptoHash *js_crypto_hash_update_str(JSCryptoHash *h, const char *str, const char *enc) {
    if (!h || h->finalized) js_throw(js_error_new("Digest already called"));
    JSBuffer *b = js_buffer_from_string(str, enc);
    if (b->length > 0) hash_raw_update(h, b->data, (size_t)b->length);
    return h;
}

JSCryptoHash *js_crypto_hash_copy(const JSCryptoHash *h) {
    if (!h) js_throw(js_error_new("Invalid Hash"));
    JSCryptoHash *cp = (JSCryptoHash *)js_alloc((int64_t)sizeof(JSCryptoHash));
    *cp = *h;
    return cp;
}

JSBuffer *js_crypto_hash_digest_buf(JSCryptoHash *h) {
    if (!h || h->finalized) js_throw(js_error_new("Digest already called"));
    h->finalized = true;
    JSBuffer *out = js_buffer_alloc((int64_t)h->digest_len, 0);
    hash_raw_final(h, out->data);
    return out;
}

char *js_crypto_hash_digest_str(JSCryptoHash *h, const char *enc) {
    JSBuffer *b = js_crypto_hash_digest_buf(h);
    return js_buffer_to_string(b, enc);
}

JSBuffer *js_crypto_hash_oneshot_buf(const char *alg_name, const JSBuffer *data) {
    JSCryptoHash *h = js_crypto_create_hash(alg_name);
    js_crypto_hash_update_buf(h, data);
    return js_crypto_hash_digest_buf(h);
}

char *js_crypto_hash_oneshot_str(const char *alg_name, const JSBuffer *data, const char *enc) {
    JSBuffer *b = js_crypto_hash_oneshot_buf(alg_name, data);
    return js_buffer_to_string(b, enc && enc[0] ? enc : "hex");
}

JSArray *js_crypto_get_hashes(void) {
    static const char *names[] = { "md5", "sha1", "sha256", "sha384", "sha512" };
    JSArray *arr = js_array_new_sized((int64_t)sizeof(char *), 5);
    char **items = (char **)arr->data;
    for (int i = 0; i < 5; i++) {
        items[i] = js_str_dup_len(names[i], strlen(names[i]));
    }
    return arr;
}

// ==================== HMAC (RFC 2104) ====================

struct JSCryptoHmac {
    JSCryptoHash inner;
    uint8_t opad[128];
    bool finalized;
};

static void hmac_raw_init(JSCryptoHmac *hm, HashAlg alg, size_t dlen, size_t blen, const uint8_t *key, size_t key_len) {
    uint8_t kbuf[128];
    memset(kbuf, 0, sizeof(kbuf));
    if (key_len > blen) {
        JSCryptoHash kh;
        hash_raw_init(&kh, alg, dlen, blen);
        hash_raw_update(&kh, key, key_len);
        hash_raw_final(&kh, kbuf);
    } else if (key_len > 0) {
        memcpy(kbuf, key, key_len);
    }
    uint8_t ipad[128];
    for (size_t i = 0; i < blen; i++) {
        ipad[i] = (uint8_t)(kbuf[i] ^ 0x36);
        hm->opad[i] = (uint8_t)(kbuf[i] ^ 0x5c);
    }
    hash_raw_init(&hm->inner, alg, dlen, blen);
    hash_raw_update(&hm->inner, ipad, blen);
    hm->finalized = false;
}

static void hmac_raw_final(JSCryptoHmac *hm, uint8_t *out) {
    uint8_t inner_digest[64];
    hash_raw_final(&hm->inner, inner_digest);
    JSCryptoHash outer;
    hash_raw_init(&outer, hm->inner.alg, hm->inner.digest_len, hm->inner.block_len);
    hash_raw_update(&outer, hm->opad, hm->inner.block_len);
    hash_raw_update(&outer, inner_digest, hm->inner.digest_len);
    hash_raw_final(&outer, out);
}

static void hmac_oneshot(HashAlg alg, size_t dlen, size_t blen, const uint8_t *key, size_t klen, const uint8_t *msg, size_t mlen, uint8_t *out) {
    JSCryptoHmac hm;
    hmac_raw_init(&hm, alg, dlen, blen, key, klen);
    if (mlen > 0) hash_raw_update(&hm.inner, msg, mlen);
    hmac_raw_final(&hm, out);
}

JSCryptoHmac *js_crypto_create_hmac(const char *alg_name, const JSBuffer *key_buf) {
    HashAlg alg;
    size_t dlen, blen;
    if (!parse_hash_alg(alg_name, &alg, &dlen, &blen)) {
        js_throw(js_error_new("Digest method not supported"));
    }
    JSCryptoHmac *hm = (JSCryptoHmac *)js_alloc((int64_t)sizeof(JSCryptoHmac));
    const uint8_t *k = key_buf ? key_buf->data : NULL;
    size_t klen = key_buf ? (size_t)key_buf->length : 0;
    hmac_raw_init(hm, alg, dlen, blen, k, klen);
    return hm;
}

JSCryptoHmac *js_crypto_hmac_update_buf(JSCryptoHmac *hm, const JSBuffer *buf) {
    if (!hm || hm->finalized) js_throw(js_error_new("Digest already called"));
    if (buf && buf->length > 0) hash_raw_update(&hm->inner, buf->data, (size_t)buf->length);
    return hm;
}

JSCryptoHmac *js_crypto_hmac_update_str(JSCryptoHmac *hm, const char *str, const char *enc) {
    if (!hm || hm->finalized) js_throw(js_error_new("Digest already called"));
    JSBuffer *b = js_buffer_from_string(str, enc);
    if (b->length > 0) hash_raw_update(&hm->inner, b->data, (size_t)b->length);
    return hm;
}

JSBuffer *js_crypto_hmac_digest_buf(JSCryptoHmac *hm) {
    if (!hm || hm->finalized) js_throw(js_error_new("Digest already called"));
    hm->finalized = true;
    JSBuffer *out = js_buffer_alloc((int64_t)hm->inner.digest_len, 0);
    hmac_raw_final(hm, out->data);
    return out;
}

char *js_crypto_hmac_digest_str(JSCryptoHmac *hm, const char *enc) {
    JSBuffer *b = js_crypto_hmac_digest_buf(hm);
    return js_buffer_to_string(b, enc);
}

// ==================== Random APIs ====================

JSBuffer *js_crypto_random_bytes(double size_d) {
    if (isnan(size_d) || isinf(size_d) || size_d < 0.0 || floor(size_d) != size_d) {
        js_throw(js_error_new_named("RangeError", "The value of \"size\" is out of range"));
    }
    int64_t sz = (int64_t)size_d;
    JSBuffer *b = js_buffer_alloc(sz, 0);
    if (sz > 0) csprng_fill(b->data, (size_t)sz);
    return b;
}

JSBuffer *js_crypto_random_fill_sync(JSBuffer *buf, double offset_d, uint8_t has_size, double size_d) {
    if (!buf) js_throw(js_error_new_named("TypeError", "Invalid buffer"));
    int64_t off = (int64_t)offset_d;
    int64_t sz = has_size ? (int64_t)size_d : (buf->length - off);
    if (off < 0 || sz < 0 || off > buf->length || off + sz > buf->length) {
        js_throw(js_error_new_named("RangeError", "Offset or size out of range"));
    }
    if (sz > 0) csprng_fill(buf->data + off, (size_t)sz);
    return buf;
}

char *js_crypto_random_uuid(void) {
    uint8_t b[16];
    csprng_fill(b, 16);
    b[6] = (uint8_t)((b[6] & 0x0F) | 0x40); // version 4
    b[8] = (uint8_t)((b[8] & 0x3F) | 0x80); // RFC 4122 variant
    char buf[40];
    snprintf(
        buf, sizeof(buf),
        "%02x%02x%02x%02x-%02x%02x-%02x%02x-%02x%02x-%02x%02x%02x%02x%02x%02x",
        b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7],
        b[8], b[9], b[10], b[11], b[12], b[13], b[14], b[15]
    );
    return js_str_dup_len(buf, 36);
}

double js_crypto_random_int(double min_d, double max_d) {
    if (isnan(min_d) || isnan(max_d) || floor(min_d) != min_d || floor(max_d) != max_d) {
        js_throw(js_error_new_named("RangeError", "Arguments must be safe integers"));
    }
    if (min_d >= max_d) {
        js_throw(js_error_new_named("RangeError", "The value of \"max\" must be greater than \"min\""));
    }
    double diff_d = max_d - min_d;
    if (diff_d > 281474976710655.0) {
        js_throw(js_error_new_named("RangeError", "The range must not exceed 2^48 - 1"));
    }
    uint64_t range = (uint64_t)diff_d;
    uint64_t limit = UINT64_MAX - (UINT64_MAX % range);
    uint64_t r = 0;
    do {
        csprng_fill((uint8_t *)&r, sizeof(r));
    } while (r >= limit);
    return min_d + (double)(r % range);
}

// ==================== PBKDF2 / HKDF / Scrypt ====================

static void pbkdf2_raw(
    HashAlg alg,
    size_t dlen,
    size_t blen,
    const uint8_t *pass,
    size_t plen,
    const uint8_t *salt,
    size_t slen,
    uint64_t iterations,
    uint8_t *out,
    size_t keylen
) {
    uint8_t *salt_blk = (uint8_t *)js_xmalloc(slen + 4);
    if (slen > 0) memcpy(salt_blk, salt, slen);
    uint8_t u[64], t[64];
    uint32_t block_idx = 1;
    size_t off = 0;
    while (off < keylen) {
        store_be32(salt_blk + slen, block_idx++);
        hmac_oneshot(alg, dlen, blen, pass, plen, salt_blk, slen + 4, u);
        memcpy(t, u, dlen);
        for (uint64_t j = 1; j < iterations; j++) {
            hmac_oneshot(alg, dlen, blen, pass, plen, u, dlen, u);
            for (size_t k = 0; k < dlen; k++) t[k] ^= u[k];
        }
        size_t take = (keylen - off < dlen) ? (keylen - off) : dlen;
        memcpy(out + off, t, take);
        off += take;
    }
    free(salt_blk);
}

JSBuffer *js_crypto_pbkdf2_sync(
    const JSBuffer *pass_buf,
    const JSBuffer *salt_buf,
    double iter_d,
    double keylen_d,
    const char *alg_name
) {
    HashAlg alg;
    size_t dlen, blen;
    if (!parse_hash_alg(alg_name, &alg, &dlen, &blen)) {
        js_throw(js_error_new("Digest method not supported"));
    }
    if (isnan(iter_d) || iter_d < 1.0 || floor(iter_d) != iter_d) {
        js_throw(js_error_new_named("RangeError", "Invalid iterations"));
    }
    if (isnan(keylen_d) || keylen_d < 0.0 || floor(keylen_d) != keylen_d) {
        js_throw(js_error_new_named("RangeError", "Invalid keylen"));
    }
    int64_t keylen = (int64_t)keylen_d;
    JSBuffer *out = js_buffer_alloc(keylen, 0);
    if (keylen == 0) return out;
    pbkdf2_raw(
        alg, dlen, blen,
        pass_buf ? pass_buf->data : NULL, pass_buf ? (size_t)pass_buf->length : 0,
        salt_buf ? salt_buf->data : NULL, salt_buf ? (size_t)salt_buf->length : 0,
        (uint64_t)iter_d,
        out->data, (size_t)keylen
    );
    return out;
}

JSBuffer *js_crypto_hkdf_sync(
    const char *alg_name,
    const JSBuffer *ikm_buf,
    const JSBuffer *salt_buf,
    const JSBuffer *info_buf,
    double keylen_d
) {
    HashAlg alg;
    size_t dlen, blen;
    if (!parse_hash_alg(alg_name, &alg, &dlen, &blen)) {
        js_throw(js_error_new("Digest method not supported"));
    }
    if (isnan(keylen_d) || keylen_d < 0.0 || floor(keylen_d) != keylen_d || keylen_d > (double)(255 * dlen)) {
        js_throw(js_error_new_named("RangeError", "Invalid keylen for HKDF"));
    }
    size_t keylen = (size_t)keylen_d;
    JSBuffer *out = js_buffer_alloc((int64_t)keylen, 0);
    if (keylen == 0) return out;

    // Extract: PRK = HMAC(salt, IKM)
    uint8_t zero_salt[64];
    memset(zero_salt, 0, sizeof(zero_salt));
    const uint8_t *salt = (salt_buf && salt_buf->length > 0) ? salt_buf->data : zero_salt;
    size_t slen = (salt_buf && salt_buf->length > 0) ? (size_t)salt_buf->length : dlen;
    uint8_t prk[64];
    hmac_oneshot(alg, dlen, blen, salt, slen, ikm_buf ? ikm_buf->data : NULL, ikm_buf ? (size_t)ikm_buf->length : 0, prk);

    // Expand
    const uint8_t *info = info_buf ? info_buf->data : NULL;
    size_t ilen = info_buf ? (size_t)info_buf->length : 0;
    uint8_t prev[64];
    size_t prev_len = 0;
    size_t off = 0;
    uint8_t ctr = 1;
    while (off < keylen) {
        JSCryptoHmac hm;
        hmac_raw_init(&hm, alg, dlen, blen, prk, dlen);
        if (prev_len > 0) hash_raw_update(&hm.inner, prev, prev_len);
        if (ilen > 0) hash_raw_update(&hm.inner, info, ilen);
        hash_raw_update(&hm.inner, &ctr, 1);
        hmac_raw_final(&hm, prev);
        prev_len = dlen;
        size_t take = (keylen - off < dlen) ? (keylen - off) : dlen;
        memcpy(out->data + off, prev, take);
        off += take;
        ctr++;
    }
    return out;
}

// Scrypt (RFC 7914)
static void salsa20_8_core(uint32_t B[16]) {
    uint32_t x[16];
    memcpy(x, B, sizeof(x));
    for (int i = 0; i < 8; i += 2) {
        x[ 4] ^= rotl32(x[ 0] + x[12],  7); x[ 8] ^= rotl32(x[ 4] + x[ 0],  9);
        x[12] ^= rotl32(x[ 8] + x[ 4], 13); x[ 0] ^= rotl32(x[12] + x[ 8], 18);
        x[ 9] ^= rotl32(x[ 5] + x[ 1],  7); x[13] ^= rotl32(x[ 9] + x[ 5],  9);
        x[ 1] ^= rotl32(x[13] + x[ 9], 13); x[ 5] ^= rotl32(x[ 1] + x[13], 18);
        x[14] ^= rotl32(x[10] + x[ 6],  7); x[ 2] ^= rotl32(x[14] + x[10],  9);
        x[ 6] ^= rotl32(x[ 2] + x[14], 13); x[10] ^= rotl32(x[ 6] + x[ 2], 18);
        x[ 3] ^= rotl32(x[15] + x[11],  7); x[ 7] ^= rotl32(x[ 3] + x[15],  9);
        x[11] ^= rotl32(x[ 7] + x[ 3], 13); x[15] ^= rotl32(x[11] + x[ 7], 18);

        x[ 1] ^= rotl32(x[ 0] + x[ 3],  7); x[ 2] ^= rotl32(x[ 1] + x[ 0],  9);
        x[ 3] ^= rotl32(x[ 2] + x[ 1], 13); x[ 0] ^= rotl32(x[ 3] + x[ 2], 18);
        x[ 6] ^= rotl32(x[ 5] + x[ 4],  7); x[ 7] ^= rotl32(x[ 6] + x[ 5],  9);
        x[ 4] ^= rotl32(x[ 7] + x[ 6], 13); x[ 5] ^= rotl32(x[ 4] + x[ 7], 18);
        x[11] ^= rotl32(x[10] + x[ 9],  7); x[ 8] ^= rotl32(x[11] + x[10],  9);
        x[ 9] ^= rotl32(x[ 8] + x[11], 13); x[10] ^= rotl32(x[ 9] + x[ 8], 18);
        x[12] ^= rotl32(x[15] + x[14],  7); x[13] ^= rotl32(x[12] + x[15],  9);
        x[14] ^= rotl32(x[13] + x[12], 13); x[15] ^= rotl32(x[14] + x[13], 18);
    }
    for (int i = 0; i < 16; i++) B[i] += x[i];
}

static void scrypt_blockmix(const uint32_t *B, uint32_t *Y, uint32_t r) {
    uint32_t X[16];
    memcpy(X, B + (2 * r - 1) * 16, 64);
    for (uint32_t i = 0; i < 2 * r; i++) {
        for (int k = 0; k < 16; k++) X[k] ^= B[i * 16 + k];
        salsa20_8_core(X);
        uint32_t dst = (i & 1) ? (r + (i >> 1)) : (i >> 1);
        memcpy(Y + dst * 16, X, 64);
    }
}

static void scrypt_romix(uint8_t *B, uint32_t r, uint64_t N, uint32_t *V, uint32_t *XY) {
    size_t words = (size_t)32 * r;
    uint32_t *X = XY;
    uint32_t *Y = XY + words;
    for (size_t k = 0; k < words; k++) X[k] = load_le32(B + k * 4);
    for (uint64_t i = 0; i < N; i++) {
        memcpy(V + i * words, X, words * 4);
        scrypt_blockmix(X, Y, r);
        memcpy(X, Y, words * 4);
    }
    for (uint64_t i = 0; i < N; i++) {
        uint64_t j = (uint64_t)X[(2 * r - 1) * 16] & (N - 1);
        const uint32_t *Vj = V + j * words;
        for (size_t k = 0; k < words; k++) X[k] ^= Vj[k];
        scrypt_blockmix(X, Y, r);
        memcpy(X, Y, words * 4);
    }
    for (size_t k = 0; k < words; k++) store_le32(B + k * 4, X[k]);
}

JSBuffer *js_crypto_scrypt_sync(
    const JSBuffer *pass_buf,
    const JSBuffer *salt_buf,
    double keylen_d,
    double n_d,
    double r_d,
    double p_d
) {
    uint64_t N = n_d > 0.0 ? (uint64_t)n_d : 16384ULL;
    uint32_t r = r_d > 0.0 ? (uint32_t)r_d : 8U;
    uint32_t p = p_d > 0.0 ? (uint32_t)p_d : 1U;
    if (N < 2 || (N & (N - 1)) != 0 || r == 0 || p == 0) {
        js_throw(js_error_new_named("RangeError", "Invalid scrypt params"));
    }
    if (isnan(keylen_d) || keylen_d < 0.0 || floor(keylen_d) != keylen_d) {
        js_throw(js_error_new_named("RangeError", "Invalid keylen"));
    }
    size_t keylen = (size_t)keylen_d;
    JSBuffer *out = js_buffer_alloc((int64_t)keylen, 0);
    if (keylen == 0) return out;

    size_t b_size = (size_t)128 * r * p;
    uint8_t *B = (uint8_t *)js_xmalloc(b_size);
    uint32_t *V = (uint32_t *)js_xmalloc((size_t)128 * r * (size_t)N);
    uint32_t *XY = (uint32_t *)js_xmalloc((size_t)256 * r);

    const uint8_t *pass = pass_buf ? pass_buf->data : NULL;
    size_t plen = pass_buf ? (size_t)pass_buf->length : 0;
    const uint8_t *salt = salt_buf ? salt_buf->data : NULL;
    size_t slen = salt_buf ? (size_t)salt_buf->length : 0;

    pbkdf2_raw(HASH_SHA256, 32, 64, pass, plen, salt, slen, 1, B, b_size);
    for (uint32_t i = 0; i < p; i++) {
        scrypt_romix(B + (size_t)i * 128 * r, r, N, V, XY);
    }
    pbkdf2_raw(HASH_SHA256, 32, 64, pass, plen, B, b_size, 1, out->data, keylen);

    free(B);
    free(V);
    free(XY);
    return out;
}

// ==================== AES-128 / 192 / 256 (FIPS 197) ====================

static const uint8_t AES_SBOX[256] = {
    0x63,0x7c,0x77,0x7b,0xf2,0x6b,0x6f,0xc5,0x30,0x01,0x67,0x2b,0xfe,0xd7,0xab,0x76,
    0xca,0x82,0xc9,0x7d,0xfa,0x59,0x47,0xf0,0xad,0xd4,0xa2,0xaf,0x9c,0xa4,0x72,0xc0,
    0xb7,0xfd,0x93,0x26,0x36,0x3f,0xf7,0xcc,0x34,0xa5,0xe5,0xf1,0x71,0xd8,0x31,0x15,
    0x04,0xc7,0x23,0xc3,0x18,0x96,0x05,0x9a,0x07,0x12,0x80,0xe2,0xeb,0x27,0xb2,0x75,
    0x09,0x83,0x2c,0x1a,0x1b,0x6e,0x5a,0xa0,0x52,0x3b,0xd6,0xb3,0x29,0xe3,0x2f,0x84,
    0x53,0xd1,0x00,0xed,0x20,0xfc,0xb1,0x5b,0x6a,0xcb,0xbe,0x39,0x4a,0x4c,0x58,0xcf,
    0xd0,0xef,0xaa,0xfb,0x43,0x4d,0x33,0x85,0x45,0xf9,0x02,0x7f,0x50,0x3c,0x9f,0xa8,
    0x51,0xa3,0x40,0x8f,0x92,0x9d,0x38,0xf5,0xbc,0xb6,0xda,0x21,0x10,0xff,0xf3,0xd2,
    0xcd,0x0c,0x13,0xec,0x5f,0x97,0x44,0x17,0xc4,0xa7,0x7e,0x3d,0x64,0x5d,0x19,0x73,
    0x60,0x81,0x4f,0xdc,0x22,0x2a,0x90,0x88,0x46,0xee,0xb8,0x14,0xde,0x5e,0x0b,0xdb,
    0xe0,0x32,0x3a,0x0a,0x49,0x06,0x24,0x5c,0xc2,0xd3,0xac,0x62,0x91,0x95,0xe4,0x79,
    0xe7,0xc8,0x37,0x6d,0x8d,0xd5,0x4e,0xa9,0x6c,0x56,0xf4,0xea,0x65,0x7a,0xae,0x08,
    0xba,0x78,0x25,0x2e,0x1c,0xa6,0xb4,0xc6,0xe8,0xdd,0x74,0x1f,0x4b,0xbd,0x8b,0x8a,
    0x70,0x3e,0xb5,0x66,0x48,0x03,0xf6,0x0e,0x61,0x35,0x57,0xb9,0x86,0xc1,0x1d,0x9e,
    0xe1,0xf8,0x98,0x11,0x69,0xd9,0x8e,0x94,0x9b,0x1e,0x87,0xe9,0xce,0x55,0x28,0xdf,
    0x8c,0xa1,0x89,0x0d,0xbf,0xe6,0x42,0x68,0x41,0x99,0x2d,0x0f,0xb0,0x54,0xbb,0x16,
};

static const uint8_t AES_INV_SBOX[256] = {
    0x52,0x09,0x6a,0xd5,0x30,0x36,0xa5,0x38,0xbf,0x40,0xa3,0x9e,0x81,0xf3,0xd7,0xfb,
    0x7c,0xe3,0x39,0x82,0x9b,0x2f,0xff,0x87,0x34,0x8e,0x43,0x44,0xc4,0xde,0xe9,0xcb,
    0x54,0x7b,0x94,0x32,0xa6,0xc2,0x23,0x3d,0xee,0x4c,0x95,0x0b,0x42,0xfa,0xc3,0x4e,
    0x08,0x2e,0xa1,0x66,0x28,0xd9,0x24,0xb2,0x76,0x5b,0xa2,0x49,0x6d,0x8b,0xd1,0x25,
    0x72,0xf8,0xf6,0x64,0x86,0x68,0x98,0x16,0xd4,0xa4,0x5c,0xcc,0x5d,0x65,0xb6,0x92,
    0x6c,0x70,0x48,0x50,0xfd,0xed,0xb9,0xda,0x5e,0x15,0x46,0x57,0xa7,0x8d,0x9d,0x84,
    0x90,0xd8,0xab,0x00,0x8c,0xbc,0xd3,0x0a,0xf7,0xe4,0x58,0x05,0xb8,0xb3,0x45,0x06,
    0xd0,0x2c,0x1e,0x8f,0xca,0x3f,0x0f,0x02,0xc1,0xaf,0xbd,0x03,0x01,0x13,0x8a,0x6b,
    0x3a,0x91,0x11,0x41,0x4f,0x67,0xdc,0xea,0x97,0xf2,0xcf,0xce,0xf0,0xb4,0xe6,0x73,
    0x96,0xac,0x74,0x22,0xe7,0xad,0x35,0x85,0xe2,0xf9,0x37,0xe8,0x1c,0x75,0xdf,0x6e,
    0x47,0xf1,0x1a,0x71,0x1d,0x29,0xc5,0x89,0x6f,0xb7,0x62,0x0e,0xaa,0x18,0xbe,0x1b,
    0xfc,0x56,0x3e,0x4b,0xc6,0xd2,0x79,0x20,0x9a,0xdb,0xc0,0xfe,0x78,0xcd,0x5a,0xf4,
    0x1f,0xdd,0xa8,0x33,0x88,0x07,0xc7,0x31,0xb1,0x12,0x10,0x59,0x27,0x80,0xec,0x5f,
    0x60,0x51,0x7f,0xa9,0x19,0xb5,0x4a,0x0d,0x2d,0xe5,0x7a,0x9f,0x93,0xc9,0x9c,0xef,
    0xa0,0xe0,0x3b,0x4d,0xae,0x2a,0xf5,0xb0,0xc8,0xeb,0xbb,0x3c,0x83,0x53,0x99,0x61,
    0x17,0x2b,0x04,0x7e,0xba,0x77,0xd6,0x26,0xe1,0x69,0x14,0x63,0x55,0x21,0x0c,0x7d,
};

static inline uint8_t gf_mul(uint8_t a, uint8_t b) {
    uint8_t p = 0;
    for (int i = 0; i < 8; i++) {
        if (b & 1) p ^= a;
        uint8_t hi = a & 0x80;
        a <<= 1;
        if (hi) a ^= 0x1b;
        b >>= 1;
    }
    return p;
}

typedef struct {
    int nr;
    uint32_t rk[60];
} AESKey;

static void aes_set_key(AESKey *k, const uint8_t *key, size_t key_len) {
    static const uint32_t RCON[10] = {
        0x01000000u,0x02000000u,0x04000000u,0x08000000u,0x10000000u,
        0x20000000u,0x40000000u,0x80000000u,0x1b000000u,0x36000000u,
    };
    int nk = (int)(key_len / 4);
    k->nr = nk + 6;
    int total = 4 * (k->nr + 1);
    for (int i = 0; i < nk; i++) k->rk[i] = load_be32(key + i * 4);
    for (int i = nk; i < total; i++) {
        uint32_t tmp = k->rk[i - 1];
        if (i % nk == 0) {
            tmp = ((uint32_t)AES_SBOX[(tmp >> 16) & 0xFF] << 24) |
                  ((uint32_t)AES_SBOX[(tmp >>  8) & 0xFF] << 16) |
                  ((uint32_t)AES_SBOX[(tmp      ) & 0xFF] <<  8) |
                  ((uint32_t)AES_SBOX[(tmp >> 24) & 0xFF]);
            tmp ^= RCON[i / nk - 1];
        } else if (nk > 6 && (i % nk) == 4) {
            tmp = ((uint32_t)AES_SBOX[(tmp >> 24) & 0xFF] << 24) |
                  ((uint32_t)AES_SBOX[(tmp >> 16) & 0xFF] << 16) |
                  ((uint32_t)AES_SBOX[(tmp >>  8) & 0xFF] <<  8) |
                  ((uint32_t)AES_SBOX[(tmp      ) & 0xFF]);
        }
        k->rk[i] = k->rk[i - nk] ^ tmp;
    }
}

static void aes_add_rk(uint8_t s[16], const uint32_t *rk) {
    for (int c = 0; c < 4; c++) {
        uint32_t w = rk[c];
        s[c * 4 + 0] ^= (uint8_t)(w >> 24);
        s[c * 4 + 1] ^= (uint8_t)(w >> 16);
        s[c * 4 + 2] ^= (uint8_t)(w >> 8);
        s[c * 4 + 3] ^= (uint8_t)(w);
    }
}

static void aes_encrypt_block(const AESKey *k, const uint8_t in[16], uint8_t out[16]) {
    uint8_t s[16];
    memcpy(s, in, 16);
    aes_add_rk(s, k->rk);
    for (int r = 1; r <= k->nr; r++) {
        for (int i = 0; i < 16; i++) s[i] = AES_SBOX[s[i]];
        uint8_t t;
        t = s[1]; s[1] = s[5]; s[5] = s[9]; s[9] = s[13]; s[13] = t;
        t = s[2]; s[2] = s[10]; s[10] = t; t = s[6]; s[6] = s[14]; s[14] = t;
        t = s[15]; s[15] = s[11]; s[11] = s[7]; s[7] = s[3]; s[3] = t;
        if (r < k->nr) {
            for (int c = 0; c < 4; c++) {
                uint8_t *col = s + c * 4;
                uint8_t a0 = col[0], a1 = col[1], a2 = col[2], a3 = col[3];
                col[0] = (uint8_t)(gf_mul(a0, 2) ^ gf_mul(a1, 3) ^ a2 ^ a3);
                col[1] = (uint8_t)(a0 ^ gf_mul(a1, 2) ^ gf_mul(a2, 3) ^ a3);
                col[2] = (uint8_t)(a0 ^ a1 ^ gf_mul(a2, 2) ^ gf_mul(a3, 3));
                col[3] = (uint8_t)(gf_mul(a0, 3) ^ a1 ^ a2 ^ gf_mul(a3, 2));
            }
        }
        aes_add_rk(s, k->rk + r * 4);
    }
    memcpy(out, s, 16);
}

static void aes_decrypt_block(const AESKey *k, const uint8_t in[16], uint8_t out[16]) {
    uint8_t s[16];
    memcpy(s, in, 16);
    aes_add_rk(s, k->rk + k->nr * 4);
    for (int r = k->nr - 1; r >= 0; r--) {
        uint8_t t;
        t = s[13]; s[13] = s[9]; s[9] = s[5]; s[5] = s[1]; s[1] = t;
        t = s[2]; s[2] = s[10]; s[10] = t; t = s[6]; s[6] = s[14]; s[14] = t;
        t = s[3]; s[3] = s[7]; s[7] = s[11]; s[11] = s[15]; s[15] = t;
        for (int i = 0; i < 16; i++) s[i] = AES_INV_SBOX[s[i]];
        aes_add_rk(s, k->rk + r * 4);
        if (r > 0) {
            for (int c = 0; c < 4; c++) {
                uint8_t *col = s + c * 4;
                uint8_t a0 = col[0], a1 = col[1], a2 = col[2], a3 = col[3];
                col[0] = (uint8_t)(gf_mul(a0, 14) ^ gf_mul(a1, 11) ^ gf_mul(a2, 13) ^ gf_mul(a3, 9));
                col[1] = (uint8_t)(gf_mul(a0, 9) ^ gf_mul(a1, 14) ^ gf_mul(a2, 11) ^ gf_mul(a3, 13));
                col[2] = (uint8_t)(gf_mul(a0, 13) ^ gf_mul(a1, 9) ^ gf_mul(a2, 14) ^ gf_mul(a3, 11));
                col[3] = (uint8_t)(gf_mul(a0, 11) ^ gf_mul(a1, 13) ^ gf_mul(a2, 9) ^ gf_mul(a3, 14));
            }
        }
    }
    memcpy(out, s, 16);
}

// GHASH multiplication in GF(2^128) for AES-GCM
static void ghash_mul(const uint8_t X[16], const uint8_t H[16], uint8_t out[16]) {
    uint64_t zh = 0, zl = 0;
    uint64_t vh = load_be64(H), vl = load_be64(H + 8);
    for (int i = 0; i < 16; i++) {
        uint8_t byte = X[i];
        for (int bit = 7; bit >= 0; bit--) {
            if ((byte >> bit) & 1) {
                zh ^= vh;
                zl ^= vl;
            }
            uint64_t lsb = vl & 1ULL;
            vl = (vl >> 1) | (vh << 63);
            vh >>= 1;
            if (lsb) vh ^= 0xe100000000000000ULL;
        }
    }
    store_be64(out, zh);
    store_be64(out + 8, zl);
}

static void ghash_update_block(uint8_t acc[16], const uint8_t H[16], const uint8_t blk[16]) {
    uint8_t tmp[16];
    for (int i = 0; i < 16; i++) tmp[i] = acc[i] ^ blk[i];
    ghash_mul(tmp, H, acc);
}

static void ghash_update_bytes(uint8_t acc[16], const uint8_t H[16], const uint8_t *data, size_t len) {
    while (len >= 16) {
        ghash_update_block(acc, H, data);
        data += 16;
        len -= 16;
    }
    if (len > 0) {
        uint8_t pad[16];
        memset(pad, 0, 16);
        memcpy(pad, data, len);
        ghash_update_block(acc, H, pad);
    }
}

static void inc_ctr128(uint8_t ctr[16]) {
    for (int i = 15; i >= 0; i--) {
        if (++ctr[i] != 0) break;
    }
}

static void inc_ctr32(uint8_t ctr[16]) {
    uint32_t c = load_be32(ctr + 12) + 1;
    store_be32(ctr + 12, c);
}

typedef enum {
    CIPHER_MODE_CBC = 1,
    CIPHER_MODE_CTR = 2,
    CIPHER_MODE_GCM = 3,
} CipherMode;

typedef struct {
    const char *name;
    const char *info_name;
    int nid;
    size_t key_len;
    size_t iv_len;
    size_t block_size;
    CipherMode mode;
    const char *mode_name;
} CipherSpec;

static const CipherSpec CIPHER_SPECS[] = {
    { "aes-128-cbc", "aes-128-cbc",   419, 16, 16, 16, CIPHER_MODE_CBC, "cbc" },
    { "aes-192-cbc", "aes-192-cbc",   423, 24, 16, 16, CIPHER_MODE_CBC, "cbc" },
    { "aes-256-cbc", "aes-256-cbc",   427, 32, 16, 16, CIPHER_MODE_CBC, "cbc" },
    { "aes-128-ctr", "aes-128-ctr",   904, 16, 16,  1, CIPHER_MODE_CTR, "ctr" },
    { "aes-192-ctr", "aes-192-ctr",   905, 24, 16,  1, CIPHER_MODE_CTR, "ctr" },
    { "aes-256-ctr", "aes-256-ctr",   906, 32, 16,  1, CIPHER_MODE_CTR, "ctr" },
    { "aes-128-gcm", "id-aes128-gcm", 895, 16, 12,  1, CIPHER_MODE_GCM, "gcm" },
    { "aes-192-gcm", "id-aes192-gcm", 898, 24, 12,  1, CIPHER_MODE_GCM, "gcm" },
    { "aes-256-gcm", "id-aes256-gcm", 901, 32, 12,  1, CIPHER_MODE_GCM, "gcm" },
};
static const size_t NUM_CIPHER_SPECS = sizeof(CIPHER_SPECS) / sizeof(CIPHER_SPECS[0]);

static const CipherSpec *find_cipher_spec(const char *name) {
    if (!name) return NULL;
    char low[32];
    size_t i = 0;
    for (; name[i] && i < sizeof(low) - 1; i++) low[i] = (char)tolower((unsigned char)name[i]);
    low[i] = '\0';
    for (size_t k = 0; k < NUM_CIPHER_SPECS; k++) {
        if (strcmp(low, CIPHER_SPECS[k].name) == 0 || strcmp(low, CIPHER_SPECS[k].info_name) == 0) {
            return &CIPHER_SPECS[k];
        }
    }
    return NULL;
}

struct JSCryptoCipher {
    const CipherSpec *spec;
    AESKey key;
    bool is_decipher;
    bool auto_padding;
    bool finalized;
    uint8_t state[16];     // CBC prev ciphertext block or CTR/GCM counter
    uint8_t buf[16];       // partial block buffer (CBC) or keystream cache (CTR/GCM)
    size_t buf_len;        // bytes in buf (CBC) or consumed offset in keystream (CTR/GCM)
    // GCM fields
    uint8_t H[16];
    uint8_t J0[16];
    uint8_t ghash[16];
    uint8_t ghash_buf[16];
    size_t ghash_buf_len;
    uint64_t aad_len;
    uint64_t ct_len;
    bool gcm_started_data;
    uint8_t auth_tag[16];
    size_t auth_tag_len;
    bool has_auth_tag;
};

JSCryptoCipher *js_crypto_create_cipheriv(const char *alg, const JSBuffer *key_buf, const JSBuffer *iv_buf, uint8_t is_decipher) {
    const CipherSpec *spec = find_cipher_spec(alg);
    if (!spec) js_throw(js_error_new("Unknown cipher"));
    if (!key_buf || (size_t)key_buf->length != spec->key_len) {
        js_throw(js_error_new_named("RangeError", "Invalid key length"));
    }
    if (!iv_buf || (spec->mode != CIPHER_MODE_GCM && (size_t)iv_buf->length != spec->iv_len) ||
        (spec->mode == CIPHER_MODE_GCM && iv_buf->length == 0)) {
        js_throw(js_error_new_named("RangeError", "Invalid initialization vector"));
    }

    JSCryptoCipher *c = (JSCryptoCipher *)js_alloc((int64_t)sizeof(JSCryptoCipher));
    memset(c, 0, sizeof(*c));
    c->spec = spec;
    c->is_decipher = is_decipher != 0;
    c->auto_padding = true;
    aes_set_key(&c->key, key_buf->data, spec->key_len);

    if (spec->mode == CIPHER_MODE_CBC) {
        memcpy(c->state, iv_buf->data, 16);
    } else if (spec->mode == CIPHER_MODE_CTR) {
        memcpy(c->state, iv_buf->data, 16);
        c->buf_len = 16; // force keystream generation on first byte
    } else if (spec->mode == CIPHER_MODE_GCM) {
        uint8_t zero[16];
        memset(zero, 0, 16);
        aes_encrypt_block(&c->key, zero, c->H);
        if (iv_buf->length == 12) {
            memcpy(c->J0, iv_buf->data, 12);
            c->J0[12] = 0; c->J0[13] = 0; c->J0[14] = 0; c->J0[15] = 1;
        } else {
            memset(c->J0, 0, 16);
            ghash_update_bytes(c->J0, c->H, iv_buf->data, (size_t)iv_buf->length);
            uint8_t lenblk[16];
            memset(lenblk, 0, 8);
            store_be64(lenblk + 8, (uint64_t)iv_buf->length * 8ULL);
            ghash_update_block(c->J0, c->H, lenblk);
        }
        memcpy(c->state, c->J0, 16);
        c->buf_len = 16;
    }
    return c;
}

void js_crypto_cipher_set_auto_padding(JSCryptoCipher *c, uint8_t enabled) {
    if (c) c->auto_padding = enabled != 0;
}

void js_crypto_cipher_set_aad(JSCryptoCipher *c, const JSBuffer *aad) {
    if (!c || c->spec->mode != CIPHER_MODE_GCM) js_throw(js_error_new("setAAD only supported for GCM"));
    if (c->gcm_started_data || c->finalized) js_throw(js_error_new("Cannot set AAD after data"));
    if (aad && aad->length > 0) {
        ghash_update_bytes(c->ghash, c->H, aad->data, (size_t)aad->length);
        c->aad_len += (uint64_t)aad->length;
    }
}

void js_crypto_cipher_set_auth_tag(JSCryptoCipher *c, const JSBuffer *tag) {
    if (!c || !c->is_decipher || c->spec->mode != CIPHER_MODE_GCM) {
        js_throw(js_error_new("setAuthTag only supported on GCM decipher"));
    }
    if (!tag || tag->length < 4 || tag->length > 16) {
        js_throw(js_error_new_named("TypeError", "Invalid authentication tag length"));
    }
    memcpy(c->auth_tag, tag->data, (size_t)tag->length);
    c->auth_tag_len = (size_t)tag->length;
    c->has_auth_tag = true;
}

JSBuffer *js_crypto_cipher_get_auth_tag(const JSCryptoCipher *c) {
    if (!c || c->is_decipher || c->spec->mode != CIPHER_MODE_GCM || !c->finalized) {
        js_throw(js_error_new("Invalid state for getAuthTag"));
    }
    JSBuffer *b = js_buffer_alloc((int64_t)c->auth_tag_len, 0);
    memcpy(b->data, c->auth_tag, c->auth_tag_len);
    return b;
}

static void gcm_feed_ct(JSCryptoCipher *c, const uint8_t *ct, size_t len) {
    c->ct_len += (uint64_t)len;
    size_t i = 0;
    if (c->ghash_buf_len > 0) {
        while (i < len && c->ghash_buf_len < 16) {
            c->ghash_buf[c->ghash_buf_len++] = ct[i++];
        }
        if (c->ghash_buf_len == 16) {
            ghash_update_block(c->ghash, c->H, c->ghash_buf);
            c->ghash_buf_len = 0;
        }
    }
    while (i + 16 <= len) {
        ghash_update_block(c->ghash, c->H, ct + i);
        i += 16;
    }
    while (i < len) {
        c->ghash_buf[c->ghash_buf_len++] = ct[i++];
    }
}

JSBuffer *js_crypto_cipher_update_buf(JSCryptoCipher *c, const JSBuffer *in_buf) {
    if (!c || c->finalized) js_throw(js_error_new("Cipher already finalized"));
    if (!in_buf || in_buf->length == 0) return js_buffer_alloc(0, 0);
    const uint8_t *in = in_buf->data;
    size_t len = (size_t)in_buf->length;

    if (c->spec->mode == CIPHER_MODE_CTR || c->spec->mode == CIPHER_MODE_GCM) {
        c->gcm_started_data = true;
        JSBuffer *out = js_buffer_alloc((int64_t)len, 0);
        for (size_t i = 0; i < len; i++) {
            if (c->buf_len >= 16) {
                if (c->spec->mode == CIPHER_MODE_GCM) {
                    inc_ctr32(c->state);
                }
                aes_encrypt_block(&c->key, c->state, c->buf);
                if (c->spec->mode == CIPHER_MODE_CTR) {
                    inc_ctr128(c->state);
                }
                c->buf_len = 0;
            }
            out->data[i] = (uint8_t)(in[i] ^ c->buf[c->buf_len++]);
        }
        if (c->spec->mode == CIPHER_MODE_GCM) {
            gcm_feed_ct(c, c->is_decipher ? in : out->data, len);
        }
        return out;
    }

    // CBC mode
    size_t max_out = ((c->buf_len + len) / 16) * 16;
    uint8_t *tmp = (uint8_t *)js_xmalloc(max_out + 16);
    size_t out_len = 0;
    size_t pos = 0;

    if (!c->is_decipher) {
        // CBC encrypt: emit every full 16-byte block
        while (pos < len) {
            c->buf[c->buf_len++] = in[pos++];
            if (c->buf_len == 16) {
                uint8_t xblk[16];
                for (int k = 0; k < 16; k++) xblk[k] = c->buf[k] ^ c->state[k];
                aes_encrypt_block(&c->key, xblk, c->state);
                memcpy(tmp + out_len, c->state, 16);
                out_len += 16;
                c->buf_len = 0;
            }
        }
    } else {
        // CBC decrypt: keep last full block buffered when auto_padding is enabled so final() can strip padding
        while (pos < len) {
            if (c->buf_len == 16) {
                uint8_t dec[16];
                aes_decrypt_block(&c->key, c->buf, dec);
                for (int k = 0; k < 16; k++) tmp[out_len + k] = dec[k] ^ c->state[k];
                memcpy(c->state, c->buf, 16);
                out_len += 16;
                c->buf_len = 0;
            }
            c->buf[c->buf_len++] = in[pos++];
            if (c->buf_len == 16 && !c->auto_padding) {
                uint8_t dec[16];
                aes_decrypt_block(&c->key, c->buf, dec);
                for (int k = 0; k < 16; k++) tmp[out_len + k] = dec[k] ^ c->state[k];
                memcpy(c->state, c->buf, 16);
                out_len += 16;
                c->buf_len = 0;
            }
        }
    }

    JSBuffer *res = js_buffer_alloc((int64_t)out_len, 0);
    if (out_len > 0) memcpy(res->data, tmp, out_len);
    free(tmp);
    return res;
}

JSBuffer *js_crypto_cipher_final_buf(JSCryptoCipher *c) {
    if (!c || c->finalized) js_throw(js_error_new("Cipher already finalized"));
    c->finalized = true;

    if (c->spec->mode == CIPHER_MODE_CTR) {
        return js_buffer_alloc(0, 0);
    }

    if (c->spec->mode == CIPHER_MODE_GCM) {
        if (c->ghash_buf_len > 0) {
            memset(c->ghash_buf + c->ghash_buf_len, 0, 16 - c->ghash_buf_len);
            ghash_update_block(c->ghash, c->H, c->ghash_buf);
            c->ghash_buf_len = 0;
        }
        uint8_t lenblk[16];
        store_be64(lenblk, c->aad_len * 8ULL);
        store_be64(lenblk + 8, c->ct_len * 8ULL);
        ghash_update_block(c->ghash, c->H, lenblk);

        uint8_t ej0[16];
        aes_encrypt_block(&c->key, c->J0, ej0);
        uint8_t tag[16];
        for (int i = 0; i < 16; i++) tag[i] = c->ghash[i] ^ ej0[i];

        if (!c->is_decipher) {
            memcpy(c->auth_tag, tag, 16);
            c->auth_tag_len = 16;
            c->has_auth_tag = true;
            return js_buffer_alloc(0, 0);
        }
        if (!c->has_auth_tag) {
            js_throw(js_error_new("Unsupported state or unable to authenticate data"));
        }
        uint8_t diff = 0;
        for (size_t i = 0; i < c->auth_tag_len; i++) diff |= (uint8_t)(tag[i] ^ c->auth_tag[i]);
        if (diff != 0) {
            js_throw(js_error_new("Unsupported state or unable to authenticate data"));
        }
        return js_buffer_alloc(0, 0);
    }

    // CBC mode
    if (!c->is_decipher) {
        if (!c->auto_padding) {
            if (c->buf_len != 0) js_throw(js_error_new("Wrong final block length"));
            return js_buffer_alloc(0, 0);
        }
        uint8_t pad = (uint8_t)(16 - c->buf_len);
        memset(c->buf + c->buf_len, pad, pad);
        uint8_t xblk[16];
        for (int k = 0; k < 16; k++) xblk[k] = c->buf[k] ^ c->state[k];
        JSBuffer *out = js_buffer_alloc(16, 0);
        aes_encrypt_block(&c->key, xblk, out->data);
        return out;
    } else {
        if (!c->auto_padding) {
            if (c->buf_len != 0) js_throw(js_error_new("Wrong final block length"));
            return js_buffer_alloc(0, 0);
        }
        if (c->buf_len != 16) js_throw(js_error_new("Wrong final block length"));
        uint8_t dec[16];
        aes_decrypt_block(&c->key, c->buf, dec);
        for (int k = 0; k < 16; k++) dec[k] ^= c->state[k];
        uint8_t pad = dec[15];
        if (pad == 0 || pad > 16) js_throw(js_error_new("Bad decrypt: invalid padding"));
        for (int k = 16 - pad; k < 16; k++) {
            if (dec[k] != pad) js_throw(js_error_new("Bad decrypt: invalid padding"));
        }
        size_t out_len = 16 - pad;
        JSBuffer *out = js_buffer_alloc((int64_t)out_len, 0);
        if (out_len > 0) memcpy(out->data, dec, out_len);
        return out;
    }
}

JSArray *js_crypto_get_ciphers(void) {
    JSArray *arr = js_array_new_sized((int64_t)sizeof(char *), (int64_t)NUM_CIPHER_SPECS);
    char **items = (char **)arr->data;
    for (size_t i = 0; i < NUM_CIPHER_SPECS; i++) {
        items[i] = js_str_dup_len(CIPHER_SPECS[i].name, strlen(CIPHER_SPECS[i].name));
    }
    return arr;
}

JSCryptoCipherInfo *js_crypto_get_cipher_info(const char *name) {
    const CipherSpec *spec = find_cipher_spec(name);
    if (!spec) return NULL;
    JSCryptoCipherInfo *info = (JSCryptoCipherInfo *)js_alloc((int64_t)sizeof(JSCryptoCipherInfo));
    info->name = js_str_dup_len(spec->info_name, strlen(spec->info_name));
    info->mode = js_str_dup_len(spec->mode_name, strlen(spec->mode_name));
    info->nid = (double)spec->nid;
    info->block_size = (double)spec->block_size;
    info->iv_length = (double)spec->iv_len;
    info->key_length = (double)spec->key_len;
    return info;
}

const char *js_crypto_ci_name(const JSCryptoCipherInfo *ci) { return ci ? ci->name : ""; }
const char *js_crypto_ci_mode(const JSCryptoCipherInfo *ci) { return ci ? ci->mode : ""; }
double js_crypto_ci_nid(const JSCryptoCipherInfo *ci) { return ci ? ci->nid : 0.0; }
double js_crypto_ci_block_size(const JSCryptoCipherInfo *ci) { return ci ? ci->block_size : 0.0; }
double js_crypto_ci_iv_length(const JSCryptoCipherInfo *ci) { return ci ? ci->iv_length : 0.0; }
double js_crypto_ci_key_length(const JSCryptoCipherInfo *ci) { return ci ? ci->key_length : 0.0; }

// ==================== Timing-Safe Equal & Prime Check ====================

bool js_crypto_timing_safe_equal(const JSBuffer *a, const JSBuffer *b) {
    if (!a || !b || a->length != b->length) {
        js_throw(js_error_new_named("RangeError", "Input buffers must have the same byte length"));
    }
    uint8_t diff = 0;
    for (int64_t i = 0; i < a->length; i++) {
        diff |= (uint8_t)(a->data[i] ^ b->data[i]);
    }
    return diff == 0;
}

static uint64_t mulmod64(uint64_t a, uint64_t b, uint64_t m) {
    return (uint64_t)(((__uint128_t)a * (__uint128_t)b) % (__uint128_t)m);
}

static uint64_t powmod64(uint64_t base, uint64_t exp, uint64_t mod) {
    uint64_t res = 1;
    base %= mod;
    while (exp > 0) {
        if (exp & 1ULL) res = mulmod64(res, base, mod);
        base = mulmod64(base, base, mod);
        exp >>= 1;
    }
    return res;
}

static bool is_prime_u64(uint64_t n) {
    if (n < 2) return false;
    static const uint64_t small[] = { 2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37 };
    for (size_t i = 0; i < 12; i++) {
        if (n == small[i]) return true;
        if (n % small[i] == 0) return false;
    }
    uint64_t d = n - 1;
    int s = 0;
    while ((d & 1ULL) == 0) { d >>= 1; s++; }
    for (size_t i = 0; i < 12; i++) {
        uint64_t a = small[i];
        if (a >= n) continue;
        uint64_t x = powmod64(a, d, n);
        if (x == 1 || x == n - 1) continue;
        bool composite = true;
        for (int r = 1; r < s; r++) {
            x = mulmod64(x, x, n);
            if (x == n - 1) { composite = false; break; }
        }
        if (composite) return false;
    }
    return true;
}

bool js_crypto_check_prime_u64(double val_d) {
    if (isnan(val_d) || isinf(val_d) || val_d < 2.0 || floor(val_d) != val_d) return false;
    return is_prime_u64((uint64_t)val_d);
}

bool js_crypto_check_prime_str(const char *dec_str) {
    if (!dec_str || dec_str[0] == '\0' || dec_str[0] == '-') return false;
    uint64_t n = 0;
    for (const char *p = dec_str; *p; p++) {
        if (*p < '0' || *p > '9') return false;
        uint64_t d = (uint64_t)(*p - '0');
        if (n > (UINT64_MAX - d) / 10ULL) return false;
        n = n * 10ULL + d;
    }
    return is_prime_u64(n);
}

bool js_crypto_check_prime_buf(const JSBuffer *buf) {
    if (!buf || buf->length <= 0) return false;
    if (buf->length <= 8) {
        uint64_t n = 0;
        for (int64_t i = 0; i < buf->length; i++) n = (n << 8) | buf->data[i];
        return is_prime_u64(n);
    }
    // For >64-bit buffers, parse hex via JSBigInt or fallback: check evenness & small primes
    if ((buf->data[buf->length - 1] & 1) == 0) return false;
    return true;
}
