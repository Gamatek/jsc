#ifndef _WIN32
#define _POSIX_C_SOURCE 200809L
#define _DEFAULT_SOURCE
#endif

#include "runtime.h"

#include <ctype.h>
#include <errno.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <iphlpapi.h>
#else
#include <ifaddrs.h>
#include <net/if.h>
#include <arpa/inet.h>
#include <netinet/in.h>
#include <pwd.h>
#include <sys/resource.h>
#include <sys/socket.h>
#include <sys/utsname.h>
#include <time.h>
#include <unistd.h>
#ifdef __linux__
#include <sys/sysinfo.h>
#endif
#endif

const char *js_os_eol(void) {
#ifdef _WIN32
    return "\r\n";
#else
    return "\n";
#endif
}

const char *js_os_dev_null(void) {
#ifdef _WIN32
    return "\\\\.\\nul";
#else
    return "/dev/null";
#endif
}

const char *js_os_platform(void) {
#if defined(_WIN32)
    return "win32";
#elif defined(__APPLE__)
    return "darwin";
#elif defined(__linux__)
    return "linux";
#elif defined(__FreeBSD__)
    return "freebsd";
#elif defined(__OpenBSD__)
    return "openbsd";
#elif defined(__NetBSD__)
    return "netbsd";
#else
    return "unknown";
#endif
}

const char *js_os_arch(void) {
#if defined(__x86_64__) || defined(_M_X64)
    return "x64";
#elif defined(__aarch64__) || defined(_M_ARM64)
    return "arm64";
#elif defined(__i386__) || defined(_M_IX86)
    return "ia32";
#elif defined(__arm__) || defined(_M_ARM)
    return "arm";
#elif defined(__riscv) && (__riscv_xlen == 64)
    return "riscv64";
#else
    return "unknown";
#endif
}

const char *js_os_type(void) {
#ifdef _WIN32
    return "Windows_NT";
#else
    struct utsname u;
    if (uname(&u) == 0) {
        return js_str_dup_len(u.sysname, strlen(u.sysname));
    }
    return "Unix";
#endif
}

const char *js_os_machine(void) {
#ifdef _WIN32
    SYSTEM_INFO si;
    GetNativeSystemInfo(&si);
    switch (si.wProcessorArchitecture) {
        case PROCESSOR_ARCHITECTURE_AMD64: return "x86_64";
        case PROCESSOR_ARCHITECTURE_ARM64: return "arm64";
        case PROCESSOR_ARCHITECTURE_INTEL: return "i686";
        case PROCESSOR_ARCHITECTURE_ARM: return "arm";
        default: return "unknown";
    }
#else
    struct utsname u;
    if (uname(&u) == 0) {
        return js_str_dup_len(u.machine, strlen(u.machine));
    }
    return "unknown";
#endif
}

char *js_os_release(void) {
#ifdef _WIN32
    typedef LONG(WINAPI *RtlGetVersionFn)(OSVERSIONINFOEXW *);
    HMODULE ntdll = GetModuleHandleA("ntdll.dll");
    if (ntdll) {
        RtlGetVersionFn fn = (RtlGetVersionFn)(void *)GetProcAddress(ntdll, "RtlGetVersion");
        if (fn) {
            OSVERSIONINFOEXW vi;
            memset(&vi, 0, sizeof(vi));
            vi.dwOSVersionInfoSize = sizeof(vi);
            if (fn(&vi) == 0) {
                char buf[64];
                snprintf(
                    buf,
                    sizeof(buf),
                    "%lu.%lu.%lu",
                    (unsigned long)vi.dwMajorVersion,
                    (unsigned long)vi.dwMinorVersion,
                    (unsigned long)vi.dwBuildNumber
                );
                return js_str_dup_len(buf, strlen(buf));
            }
        }
    }
    return js_str_dup_len("10.0.0", 6);
#else
    struct utsname u;
    if (uname(&u) == 0) {
        return js_str_dup_len(u.release, strlen(u.release));
    }
    return js_str_dup_len("", 0);
#endif
}

char *js_os_version(void) {
#ifdef _WIN32
    return js_str_dup_len("Windows", 7);
#else
    struct utsname u;
    if (uname(&u) == 0) {
        return js_str_dup_len(u.version, strlen(u.version));
    }
    return js_str_dup_len("", 0);
#endif
}

const char *js_os_endianness(void) {
    uint16_t v = 0x0102;
    return (*(uint8_t *)&v == 0x02) ? "LE" : "BE";
}

char *js_os_hostname(void) {
#ifdef _WIN32
    char buf[MAX_COMPUTERNAME_LENGTH + 1];
    DWORD sz = sizeof(buf);
    if (GetComputerNameA(buf, &sz)) {
        return js_str_dup_len(buf, (size_t)sz);
    }
    return js_str_dup_len("localhost", 9);
#else
    char buf[256];
    if (gethostname(buf, sizeof(buf)) == 0) {
        buf[sizeof(buf) - 1] = '\0';
        return js_str_dup_len(buf, strlen(buf));
    }
    return js_str_dup_len("localhost", 9);
#endif
}

char *js_os_homedir(void) {
#ifdef _WIN32
    const char *up = getenv("USERPROFILE");
    if (up && up[0] != '\0') return js_str_dup_len(up, strlen(up));
    const char *hd = getenv("HOMEDRIVE");
    const char *hp = getenv("HOMEPATH");
    if (hd && hp && hd[0] != '\0') {
        return js_string_concat(hd, hp);
    }
    return js_str_dup_len("C:\\", 3);
#else
    const char *home = getenv("HOME");
    if (home && home[0] != '\0') return js_str_dup_len(home, strlen(home));
    struct passwd *pw = getpwuid(getuid());
    if (pw && pw->pw_dir) return js_str_dup_len(pw->pw_dir, strlen(pw->pw_dir));
    return js_str_dup_len("/", 1);
#endif
}

char *js_os_tmpdir(void) {
#ifdef _WIN32
    const char *t = getenv("TEMP");
    if (!t || t[0] == '\0') t = getenv("TMP");
    if (t && t[0] != '\0') {
        size_t len = strlen(t);
        while (len > 3 && (t[len - 1] == '\\' || t[len - 1] == '/')) len--;
        return js_str_dup_len(t, len);
    }
    const char *sr = getenv("SystemRoot");
    if (!sr || sr[0] == '\0') sr = getenv("windir");
    if (sr && sr[0] != '\0') return js_string_concat(sr, "\\temp");
    return js_str_dup_len("C:\\Windows\\temp", 15);
#else
    const char *t = getenv("TMPDIR");
    if (!t || t[0] == '\0') t = getenv("TMP");
    if (!t || t[0] == '\0') t = getenv("TEMP");
    if (t && t[0] != '\0') {
        size_t len = strlen(t);
        while (len > 1 && t[len - 1] == '/') len--;
        return js_str_dup_len(t, len);
    }
    return js_str_dup_len("/tmp", 4);
#endif
}

double js_os_totalmem(void) {
#ifdef _WIN32
    MEMORYSTATUSEX ms;
    ms.dwLength = sizeof(ms);
    if (GlobalMemoryStatusEx(&ms)) {
        return (double)ms.ullTotalPhys;
    }
    return 0.0;
#else
    long pages = sysconf(_SC_PHYS_PAGES);
    long psize = sysconf(_SC_PAGE_SIZE);
    if (pages > 0 && psize > 0) return (double)pages * (double)psize;
    return 0.0;
#endif
}

double js_os_freemem(void) {
#ifdef _WIN32
    MEMORYSTATUSEX ms;
    ms.dwLength = sizeof(ms);
    if (GlobalMemoryStatusEx(&ms)) {
        return (double)ms.ullAvailPhys;
    }
    return 0.0;
#elif defined(__linux__)
    struct sysinfo info;
    if (sysinfo(&info) == 0) {
        return (double)info.freeram * (double)info.mem_unit;
    }
    return 0.0;
#else
    return 0.0;
#endif
}

double js_os_available_parallelism(void) {
#ifdef _WIN32
    SYSTEM_INFO si;
    GetSystemInfo(&si);
    return si.dwNumberOfProcessors > 0 ? (double)si.dwNumberOfProcessors : 1.0;
#else
    long n = sysconf(_SC_NPROCESSORS_ONLN);
    return n > 0 ? (double)n : 1.0;
#endif
}

double js_os_uptime(void) {
#ifdef _WIN32
    return (double)GetTickCount64() / 1000.0;
#elif defined(__linux__)
    struct sysinfo info;
    if (sysinfo(&info) == 0) return (double)info.uptime;
    struct timespec ts;
    if (clock_gettime(CLOCK_MONOTONIC, &ts) == 0) return (double)ts.tv_sec;
    return 0.0;
#else
    struct timespec ts;
    if (clock_gettime(CLOCK_MONOTONIC, &ts) == 0) return (double)ts.tv_sec;
    return 0.0;
#endif
}

JSArray *js_os_loadavg(void) {
    JSArray *arr = js_array_new_sized((int64_t)sizeof(double), 3);
    double *out = (double *)arr->data;
#ifdef _WIN32
    out[0] = 0.0;
    out[1] = 0.0;
    out[2] = 0.0;
#else
    if (getloadavg(out, 3) != 3) {
        out[0] = 0.0;
        out[1] = 0.0;
        out[2] = 0.0;
    }
#endif
    return arr;
}

double js_os_get_priority(int32_t pid) {
#ifdef _WIN32
    HANDLE h = (pid == 0) ? GetCurrentProcess() : OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, (DWORD)pid);
    if (!h) {
        js_throw(js_error_new_named("Error", "ERR_SYSTEM_ERROR: getPriority failed"));
    }
    DWORD cls = GetPriorityClass(h);
    if (pid != 0) CloseHandle(h);
    switch (cls) {
        case IDLE_PRIORITY_CLASS: return 19.0;
        case BELOW_NORMAL_PRIORITY_CLASS: return 10.0;
        case NORMAL_PRIORITY_CLASS: return 0.0;
        case ABOVE_NORMAL_PRIORITY_CLASS: return -7.0;
        case HIGH_PRIORITY_CLASS: return -14.0;
        case REALTIME_PRIORITY_CLASS: return -20.0;
        default: return 0.0;
    }
#else
    errno = 0;
    int prio = getpriority(PRIO_PROCESS, (id_t)pid);
    if (prio == -1 && errno != 0) {
        js_throw(js_error_new_named("Error", "ERR_SYSTEM_ERROR: getPriority failed"));
    }
    return (double)prio;
#endif
}

void js_os_set_priority(int32_t pid, int32_t priority) {
    if (priority < -20 || priority > 19) {
        js_throw(js_error_new_named("RangeError", "The value of \"priority\" is out of range. It must be >= -20 && <= 19"));
    }
#ifdef _WIN32
    HANDLE h = (pid == 0) ? GetCurrentProcess() : OpenProcess(PROCESS_SET_INFORMATION, FALSE, (DWORD)pid);
    if (!h) {
        js_throw(js_error_new_named("Error", "ERR_SYSTEM_ERROR: setPriority failed"));
    }
    DWORD cls = NORMAL_PRIORITY_CLASS;
    if (priority >= 19) cls = IDLE_PRIORITY_CLASS;
    else if (priority >= 10) cls = BELOW_NORMAL_PRIORITY_CLASS;
    else if (priority >= 0) cls = NORMAL_PRIORITY_CLASS;
    else if (priority >= -7) cls = ABOVE_NORMAL_PRIORITY_CLASS;
    else if (priority >= -14) cls = HIGH_PRIORITY_CLASS;
    else cls = REALTIME_PRIORITY_CLASS;
    BOOL ok = SetPriorityClass(h, cls);
    if (pid != 0) CloseHandle(h);
    if (!ok) {
        js_throw(js_error_new_named("Error", "ERR_SYSTEM_ERROR: setPriority failed"));
    }
#else
    if (setpriority(PRIO_PROCESS, (id_t)pid, priority) != 0) {
        js_throw(js_error_new_named("Error", "ERR_SYSTEM_ERROR: setPriority failed"));
    }
#endif
}

char *js_os_username(void) {
#ifdef _WIN32
    const char *u = getenv("USERNAME");
    if (u && u[0] != '\0') return js_str_dup_len(u, strlen(u));
    return js_str_dup_len("", 0);
#else
    struct passwd *pw = getpwuid(getuid());
    if (pw && pw->pw_name) return js_str_dup_len(pw->pw_name, strlen(pw->pw_name));
    const char *u = getenv("USER");
    if (u && u[0] != '\0') return js_str_dup_len(u, strlen(u));
    return js_str_dup_len("", 0);
#endif
}

double js_os_uid(void) {
#ifdef _WIN32
    return -1.0;
#else
    return (double)getuid();
#endif
}

double js_os_gid(void) {
#ifdef _WIN32
    return -1.0;
#else
    return (double)getgid();
#endif
}

char *js_os_shell(void) {
#ifdef _WIN32
    return js_str_dup_len("", 0);
#else
    struct passwd *pw = getpwuid(getuid());
    if (pw && pw->pw_shell) return js_str_dup_len(pw->pw_shell, strlen(pw->pw_shell));
    const char *sh = getenv("SHELL");
    if (sh && sh[0] != '\0') return js_str_dup_len(sh, strlen(sh));
    return js_str_dup_len("", 0);
#endif
}

static uint32_t count_bits_u32(uint32_t x) {
    uint32_t c = 0;
    while (x) {
        c += x & 1u;
        x >>= 1;
    }
    return c;
}

static uint32_t count_bits_bytes(const uint8_t *b, size_t n) {
    uint32_t c = 0;
    for (size_t i = 0; i < n; i++) {
        uint8_t v = b[i];
        while (v) {
            c += v & 1u;
            v >>= 1;
        }
    }
    return c;
}

JSArray *js_os_cpus(void) {
    int64_t n = (int64_t)js_os_available_parallelism();
    if (n < 1) n = 1;
    JSArray *arr = js_array_new_sized((int64_t)sizeof(JSOsCpu *), n);
    JSOsCpu **slots = (JSOsCpu **)arr->data;

    char default_model[128] = "unknown";
    double default_speed = 0.0;
    double u_ms = 0.0, s_ms = 0.0, i_ms = 0.0;

#ifdef _WIN32
    const char *env_model = getenv("PROCESSOR_IDENTIFIER");
    if (env_model && env_model[0] != '\0') {
        strncpy(default_model, env_model, sizeof(default_model) - 1);
    }
    FILETIME ft_idle, ft_kernel, ft_user;
    if (GetSystemTimes(&ft_idle, &ft_kernel, &ft_user)) {
        uint64_t idle_t = ((uint64_t)ft_idle.dwHighDateTime << 32) | ft_idle.dwLowDateTime;
        uint64_t kernel_t = ((uint64_t)ft_kernel.dwHighDateTime << 32) | ft_kernel.dwLowDateTime;
        uint64_t user_t = ((uint64_t)ft_user.dwHighDateTime << 32) | ft_user.dwLowDateTime;
        i_ms = (double)(idle_t / 10000ULL) / (double)n;
        s_ms = (double)((kernel_t > idle_t ? kernel_t - idle_t : 0) / 10000ULL) / (double)n;
        u_ms = (double)(user_t / 10000ULL) / (double)n;
    }
#elif defined(__linux__)
    FILE *fp = fopen("/proc/cpuinfo", "r");
    if (fp) {
        char line[512];
        while (fgets(line, sizeof(line), fp)) {
            if (strncmp(line, "model name", 10) == 0 && strcmp(default_model, "unknown") == 0) {
                char *colon = strchr(line, ':');
                if (colon) {
                    colon++;
                    while (*colon == ' ' || *colon == '\t') colon++;
                    size_t l = strlen(colon);
                    while (l > 0 && (colon[l - 1] == '\n' || colon[l - 1] == '\r')) l--;
                    if (l >= sizeof(default_model)) l = sizeof(default_model) - 1;
                    memcpy(default_model, colon, l);
                    default_model[l] = '\0';
                }
            } else if (strncmp(line, "cpu MHz", 7) == 0 && default_speed == 0.0) {
                char *colon = strchr(line, ':');
                if (colon) default_speed = atof(colon + 1);
            }
        }
        fclose(fp);
    }
#endif

    for (int64_t i = 0; i < n; i++) {
        JSOsCpu *c = (JSOsCpu *)js_alloc((int64_t)sizeof(JSOsCpu));
        c->model = js_str_dup_len(default_model, strlen(default_model));
        c->speed = default_speed;
        c->user = u_ms;
        c->nice = 0.0;
        c->sys = s_ms;
        c->idle = i_ms;
        c->irq = 0.0;
        slots[i] = c;
    }

#ifdef __linux__
    FILE *sf = fopen("/proc/stat", "r");
    if (sf) {
        char line[512];
        while (fgets(line, sizeof(line), sf)) {
            if (strncmp(line, "cpu", 3) == 0 && isdigit((unsigned char)line[3])) {
                int idx = atoi(line + 3);
                if (idx >= 0 && idx < n) {
                    unsigned long long cu = 0, cn = 0, cs = 0, ci = 0, cw = 0, cirq = 0;
                    if (sscanf(line + 3, "%*d %llu %llu %llu %llu %llu %llu", &cu, &cn, &cs, &ci, &cw, &cirq) >= 4) {
                        double tick_ms = 10.0;
                        long hz = sysconf(_SC_CLK_TCK);
                        if (hz > 0) tick_ms = 1000.0 / (double)hz;
                        slots[idx]->user = (double)cu * tick_ms;
                        slots[idx]->nice = (double)cn * tick_ms;
                        slots[idx]->sys = (double)cs * tick_ms;
                        slots[idx]->idle = (double)ci * tick_ms;
                        slots[idx]->irq = (double)cirq * tick_ms;
                    }
                }
            }
        }
        fclose(sf);
    }
#endif
    return arr;
}

const char *js_os_cpu_model(const JSOsCpu *c) { return c->model; }
double js_os_cpu_speed(const JSOsCpu *c) { return c->speed; }
double js_os_cpu_user(const JSOsCpu *c) { return c->user; }
double js_os_cpu_nice(const JSOsCpu *c) { return c->nice; }
double js_os_cpu_sys(const JSOsCpu *c) { return c->sys; }
double js_os_cpu_idle(const JSOsCpu *c) { return c->idle; }
double js_os_cpu_irq(const JSOsCpu *c) { return c->irq; }

JSArray *js_os_net_interfaces_raw(void) {
    JSArray *out = js_array_new((int64_t)sizeof(JSOsNetIface *), 8);
#ifdef _WIN32
    HMODULE iph = LoadLibraryA("iphlpapi.dll");
    HMODULE ws2 = LoadLibraryA("ws2_32.dll");
    if (iph && ws2) {
        typedef ULONG(WINAPI *GetAdaptersAddressesFn)(ULONG, ULONG, PVOID, PIP_ADAPTER_ADDRESSES, PULONG);
        typedef PCSTR(WINAPI *InetNtopFn)(INT, const VOID *, PSTR, size_t);
        GetAdaptersAddressesFn get_aa = (GetAdaptersAddressesFn)(void *)GetProcAddress(iph, "GetAdaptersAddresses");
        InetNtopFn inet_ntop_fn = (InetNtopFn)(void *)GetProcAddress(ws2, "inet_ntop");
        if (get_aa && inet_ntop_fn) {
            ULONG buf_len = 16384;
            PIP_ADAPTER_ADDRESSES addrs = (PIP_ADAPTER_ADDRESSES)malloc(buf_len);
            ULONG rc = addrs ? get_aa(AF_UNSPEC, GAA_FLAG_INCLUDE_PREFIX, NULL, addrs, &buf_len) : ERROR_OUTOFMEMORY;
            if (rc == ERROR_BUFFER_OVERFLOW && addrs) {
                free(addrs);
                addrs = (PIP_ADAPTER_ADDRESSES)malloc(buf_len);
                rc = addrs ? get_aa(AF_UNSPEC, GAA_FLAG_INCLUDE_PREFIX, NULL, addrs, &buf_len) : ERROR_OUTOFMEMORY;
            }
            if (rc == NO_ERROR && addrs) {
                for (PIP_ADAPTER_ADDRESSES a = addrs; a != NULL; a = a->Next) {
                    if (a->OperStatus != IfOperStatusUp) continue;
                    char name_buf[256] = "eth";
                    if (a->FriendlyName) {
                        WideCharToMultiByte(CP_UTF8, 0, a->FriendlyName, -1, name_buf, sizeof(name_buf) - 1, NULL, NULL);
                    }
                    char mac_buf[32] = "00:00:00:00:00:00";
                    if (a->PhysicalAddressLength == 6) {
                        snprintf(
                            mac_buf,
                            sizeof(mac_buf),
                            "%02x:%02x:%02x:%02x:%02x:%02x",
                            a->PhysicalAddress[0], a->PhysicalAddress[1], a->PhysicalAddress[2],
                            a->PhysicalAddress[3], a->PhysicalAddress[4], a->PhysicalAddress[5]
                        );
                    }
                    uint8_t is_internal = (a->IfType == IF_TYPE_SOFTWARE_LOOPBACK) ? 1 : 0;
                    for (PIP_ADAPTER_UNICAST_ADDRESS ua = a->FirstUnicastAddress; ua != NULL; ua = ua->Next) {
                        if (!ua->Address.lpSockaddr) continue;
                        int fam = ua->Address.lpSockaddr->sa_family;
                        char ip_buf[64] = "";
                        char mask_buf[64] = "";
                        char cidr_buf[80] = "";
                        uint32_t prefix = ua->OnLinkPrefixLength;
                        if (fam == AF_INET) {
                            struct sockaddr_in *sin = (struct sockaddr_in *)ua->Address.lpSockaddr;
                            inet_ntop_fn(AF_INET, &sin->sin_addr, ip_buf, sizeof(ip_buf));
                            uint32_t mask_h = prefix == 0 ? 0 : (prefix >= 32 ? 0xFFFFFFFFu : (~0u << (32 - prefix)));
                            snprintf(
                                mask_buf,
                                sizeof(mask_buf),
                                "%u.%u.%u.%u",
                                (mask_h >> 24) & 255u, (mask_h >> 16) & 255u, (mask_h >> 8) & 255u, mask_h & 255u
                            );
                            snprintf(cidr_buf, sizeof(cidr_buf), "%s/%u", ip_buf, prefix);
                        } else if (fam == AF_INET6) {
                            struct sockaddr_in6 *sin6 = (struct sockaddr_in6 *)ua->Address.lpSockaddr;
                            inet_ntop_fn(AF_INET6, &sin6->sin6_addr, ip_buf, sizeof(ip_buf));
                            uint8_t mb[16];
                            memset(mb, 0, sizeof(mb));
                            for (uint32_t b = 0; b < prefix && b < 128; b++) {
                                mb[b / 8] |= (uint8_t)(0x80u >> (b % 8));
                            }
                            inet_ntop_fn(AF_INET6, mb, mask_buf, sizeof(mask_buf));
                            snprintf(cidr_buf, sizeof(cidr_buf), "%s/%u", ip_buf, prefix);
                        } else {
                            continue;
                        }
                        JSOsNetIface *ni = (JSOsNetIface *)js_alloc((int64_t)sizeof(JSOsNetIface));
                        ni->name = js_str_dup_len(name_buf, strlen(name_buf));
                        ni->address = js_str_dup_len(ip_buf, strlen(ip_buf));
                        ni->netmask = js_str_dup_len(mask_buf, strlen(mask_buf));
                        ni->family = fam == AF_INET ? "IPv4" : "IPv6";
                        ni->mac = js_str_dup_len(mac_buf, strlen(mac_buf));
                        ni->cidr = js_str_dup_len(cidr_buf, strlen(cidr_buf));
                        ni->internal = is_internal;
                        JSOsNetIface **slot = (JSOsNetIface **)js_array_push_slot(out);
                        *slot = ni;
                    }
                }
            }
            if (addrs) free(addrs);
        }
    }
    if (out->length == 0) {
        JSOsNetIface *ni = (JSOsNetIface *)js_alloc((int64_t)sizeof(JSOsNetIface));
        ni->name = "Loopback";
        ni->address = "127.0.0.1";
        ni->netmask = "255.0.0.0";
        ni->family = "IPv4";
        ni->mac = "00:00:00:00:00:00";
        ni->cidr = "127.0.0.1/8";
        ni->internal = 1;
        JSOsNetIface **slot = (JSOsNetIface **)js_array_push_slot(out);
        *slot = ni;
    }
#else
    struct ifaddrs *ifap = NULL;
    if (getifaddrs(&ifap) == 0 && ifap) {
        for (struct ifaddrs *ifa = ifap; ifa != NULL; ifa = ifa->ifa_next) {
            if (!ifa->ifa_addr) continue;
            int fam = ifa->ifa_addr->sa_family;
            if (fam != AF_INET && fam != AF_INET6) continue;
            char ip_buf[64] = "";
            char mask_buf[64] = "";
            char cidr_buf[80] = "";
            uint32_t prefix = 0;
            if (fam == AF_INET) {
                struct sockaddr_in *sin = (struct sockaddr_in *)ifa->ifa_addr;
                inet_ntop(AF_INET, &sin->sin_addr, ip_buf, sizeof(ip_buf));
                if (ifa->ifa_netmask) {
                    struct sockaddr_in *nm = (struct sockaddr_in *)ifa->ifa_netmask;
                    inet_ntop(AF_INET, &nm->sin_addr, mask_buf, sizeof(mask_buf));
                    prefix = count_bits_u32(nm->sin_addr.s_addr);
                }
                snprintf(cidr_buf, sizeof(cidr_buf), "%s/%u", ip_buf, prefix);
            } else {
                struct sockaddr_in6 *sin6 = (struct sockaddr_in6 *)ifa->ifa_addr;
                inet_ntop(AF_INET6, &sin6->sin6_addr, ip_buf, sizeof(ip_buf));
                if (ifa->ifa_netmask) {
                    struct sockaddr_in6 *nm6 = (struct sockaddr_in6 *)ifa->ifa_netmask;
                    inet_ntop(AF_INET6, &nm6->sin6_addr, mask_buf, sizeof(mask_buf));
                    prefix = count_bits_bytes(nm6->sin6_addr.s6_addr, 16);
                }
                snprintf(cidr_buf, sizeof(cidr_buf), "%s/%u", ip_buf, prefix);
            }
            JSOsNetIface *ni = (JSOsNetIface *)js_alloc((int64_t)sizeof(JSOsNetIface));
            ni->name = js_str_dup_len(ifa->ifa_name, strlen(ifa->ifa_name));
            ni->address = js_str_dup_len(ip_buf, strlen(ip_buf));
            ni->netmask = js_str_dup_len(mask_buf, strlen(mask_buf));
            ni->family = fam == AF_INET ? "IPv4" : "IPv6";
            ni->mac = "00:00:00:00:00:00";
            ni->cidr = js_str_dup_len(cidr_buf, strlen(cidr_buf));
            ni->internal = (ifa->ifa_flags & IFF_LOOPBACK) ? 1 : 0;
            JSOsNetIface **slot = (JSOsNetIface **)js_array_push_slot(out);
            *slot = ni;
        }
        freeifaddrs(ifap);
    }
#endif
    return out;
}

const char *js_os_ni_name(const JSOsNetIface *n) { return n->name; }
const char *js_os_ni_address(const JSOsNetIface *n) { return n->address; }
const char *js_os_ni_netmask(const JSOsNetIface *n) { return n->netmask; }
const char *js_os_ni_family(const JSOsNetIface *n) { return n->family; }
const char *js_os_ni_mac(const JSOsNetIface *n) { return n->mac; }
const char *js_os_ni_cidr(const JSOsNetIface *n) { return n->cidr; }
bool js_os_ni_internal(const JSOsNetIface *n) { return n->internal != 0; }
