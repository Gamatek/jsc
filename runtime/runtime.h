#ifndef JSC_RUNTIME_H
#define JSC_RUNTIME_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

typedef struct {
    uint8_t *data;
    int64_t length;
    int64_t capacity;
    int64_t elem_size;
} JSArray;

typedef struct {
    int64_t key_kind;
    int64_t val_size;
    int64_t capacity;
    int64_t size;
    int64_t used;
    uint8_t *states;   // 0=empty, 1=occupied, 2=tombstone
    uint64_t *keys;
    uint8_t *values;
} JSMap;

typedef struct {
    const char *message; // offset 0 ("message" < "name")
    const char *name;    // offset 8
} JSError;

typedef struct JSPromise JSPromise;
typedef void (*JSTryBodyFn)(void *env);
typedef double (*JSArrayCmpFn)(void *env, const void *a, const void *b);

// core.c
extern uint8_t *js_arena_cur;
extern uint8_t *js_arena_end;
void *js_alloc(int64_t size);
void *js_alloc_slow(int64_t size);
void *js_xmalloc(size_t size);
void *js_xrealloc(void *ptr, size_t size);
int js_hex_val(char c);
size_t js_i64_to_buf(int64_t val, char *buf);
void js_init_console(void);
void js_set_stderr(uint8_t enabled);
void js_print_number(double value);
void js_print_bool(uint8_t value);
void js_print_string(const char *str);
void js_print_quoted_string(const char *str);
void js_print_space(void);
void js_print_newline(void);
double js_pow(double base, double exp);
int32_t js_to_int32(double value);
int64_t js_to_clamped_index(double value, int64_t min_val, int64_t max_val);
char *js_number_to_string(double value);
const char *js_bool_to_string(uint8_t value);
double js_string_to_number(const char *str);
bool js_string_to_bool(const char *str);
char *js_json_number(double value);

// string.c
char *js_str_dup_len(const char *src, size_t len);
char *js_string_concat(const char *a, const char *b);
bool js_string_eq(const char *a, const char *b);
char *js_json_escape_string(const char *str);
void *js_sb_new(int64_t initial_cap);
void js_sb_append(void *sb, const char *str);
void js_sb_append_number(void *sb, double value, uint8_t json_mode);
char *js_sb_finish(void *sb);

// array.c
int64_t js_to_index(double value);
JSArray *js_array_new(int64_t elem_size, int64_t initial_cap);
JSArray *js_array_new_sized(int64_t elem_size, int64_t length);
JSArray *js_array_concat(JSArray *a, JSArray *b);
double js_array_length(JSArray *arr);
int64_t js_array_length_i64(JSArray *arr);
void js_array_oob(int64_t index, int64_t length);
void *js_array_elem_ptr(JSArray *arr, int64_t index);
void *js_array_push_slot(JSArray *arr);
void *js_array_pop_slot(JSArray *arr);
void *js_array_shift_slot(JSArray *arr);
void *js_array_unshift_slot(JSArray *arr);
JSArray *js_array_reverse(JSArray *arr);
JSArray *js_array_slice(JSArray *arr, double start_d, uint8_t has_end, double end_d);
void js_array_sort(JSArray *arr, JSArrayCmpFn cmp, void *env);

// collections.c
JSMap *js_map_new(int64_t key_kind, int64_t val_size);
void *js_map_set_slot(JSMap *m, uint64_t raw_key);
void *js_map_get_slot(JSMap *m, uint64_t raw_key);
bool js_map_has(JSMap *m, uint64_t raw_key);
bool js_map_delete(JSMap *m, uint64_t raw_key);
void js_map_clear(JSMap *m);
double js_map_size(JSMap *m);

// async.c
JSError *js_error_new(const char *message);
JSError *js_error_new_named(const char *name, const char *message);
void js_throw(JSError *err);
void js_rethrow(void);
JSError *js_get_exception(void);
bool js_try_exec(JSTryBodyFn body_fn, void *env);
double js_set_timeout(JSTryBodyFn fn, void *env, double delay_d);
void js_clear_timeout(double id_d);
void js_event_loop_run(void);
JSPromise *js_promise_new(int64_t val_size);
void *js_promise_fulfill_slot(JSPromise *p);
void js_promise_notify_fulfilled(JSPromise *p);
void js_promise_reject(JSPromise *p, JSError *err);
int32_t js_promise_state(JSPromise *p);
void *js_promise_value_ptr(JSPromise *p);
JSError *js_promise_reason(JSPromise *p);
void js_promise_add_reaction(JSPromise *p, JSTryBodyFn fn, void *env, JSPromise *reject_target);
void *js_promise_await(JSPromise *p);

// bigint.c
typedef struct JSBigInt JSBigInt;
JSBigInt *js_bigint_from_str(const char *str);
JSBigInt *js_bigint_from_double(double d);
JSBigInt *js_bigint_from_bool(uint8_t b);
char *js_bigint_to_string(const JSBigInt *a);
void js_print_bigint(const JSBigInt *a);
bool js_bigint_to_bool(const JSBigInt *a);
int32_t js_bigint_cmp(const JSBigInt *a, const JSBigInt *b);
bool js_bigint_eq(const JSBigInt *a, const JSBigInt *b);
JSBigInt *js_bigint_neg(const JSBigInt *a);
JSBigInt *js_bigint_add(const JSBigInt *a, const JSBigInt *b);
JSBigInt *js_bigint_sub(const JSBigInt *a, const JSBigInt *b);
JSBigInt *js_bigint_mul(const JSBigInt *a, const JSBigInt *b);
JSBigInt *js_bigint_div(const JSBigInt *a, const JSBigInt *b);
JSBigInt *js_bigint_mod(const JSBigInt *a, const JSBigInt *b);
JSBigInt *js_bigint_pow(const JSBigInt *base, const JSBigInt *exp);
JSBigInt *js_bigint_not(const JSBigInt *a);
JSBigInt *js_bigint_and(const JSBigInt *a, const JSBigInt *b);
JSBigInt *js_bigint_or(const JSBigInt *a, const JSBigInt *b);
JSBigInt *js_bigint_xor(const JSBigInt *a, const JSBigInt *b);
JSBigInt *js_bigint_shl(const JSBigInt *a, const JSBigInt *shift);
JSBigInt *js_bigint_shr(const JSBigInt *a, const JSBigInt *shift);

// regexp.c
typedef struct JSRegExp JSRegExp;
JSRegExp *js_regexp_new(const char *pattern, const char *flags_in);
const char *js_regexp_source(JSRegExp *re);
const char *js_regexp_flags(JSRegExp *re);
bool js_regexp_has_flag(JSRegExp *re, uint8_t bit);
double js_regexp_get_last_index(JSRegExp *re);
void js_regexp_set_last_index(JSRegExp *re, double idx);
char *js_regexp_to_string(JSRegExp *re);
void js_print_regexp(JSRegExp *re);
bool js_regexp_test(JSRegExp *re, const char *str);
JSArray *js_regexp_exec(JSRegExp *re, const char *str);
double js_string_search_regex(const char *str, JSRegExp *re);
JSArray *js_string_match_regex(const char *str, JSRegExp *re);
char *js_string_replace_regex(const char *str, JSRegExp *re, const char *repl, uint8_t force_all);
JSArray *js_string_split_regex(const char *str, JSRegExp *re);

// fs.c
typedef struct {
    double size;
    double mtime_ms;
    double mode;
    uint8_t is_file;
    uint8_t is_dir;
    uint8_t is_symlink;
} JSFsStat;
bool js_fs_exists_sync(const char *path);
char *js_fs_read_file_sync(const char *path);
void js_fs_write_file_sync(const char *path, const char *data, uint8_t append);
void js_fs_unlink_sync(const char *path);
void js_fs_rename_sync(const char *old_path, const char *new_path);
void js_fs_copy_file_sync(const char *src, const char *dest, int32_t mode);
void js_fs_mkdir_sync(const char *path, uint8_t recursive);
void js_fs_rmdir_sync(const char *path);
void js_fs_rm_sync(const char *path, uint8_t recursive, uint8_t force);
JSArray *js_fs_readdir_sync(const char *path);
JSFsStat *js_fs_stat_sync(const char *path, uint8_t is_lstat);
bool js_fs_stat_is_file(const JSFsStat *st);
bool js_fs_stat_is_dir(const JSFsStat *st);
bool js_fs_stat_is_symlink(const JSFsStat *st);
char *js_fs_realpath_sync(const char *path);
void js_fs_access_sync(const char *path, int32_t mode);
char *js_fs_mkdtemp_sync(const char *prefix);
double js_fs_open_sync(const char *path, const char *flags, int32_t mode);
void js_fs_close_sync(int32_t fd);
double js_fs_write_sync(int32_t fd, const char *data);
void js_fs_fsync_sync(int32_t fd);
void js_fs_fdatasync_sync(int32_t fd);
JSFsStat *js_fs_fstat_sync(int32_t fd);
void js_fs_ftruncate_sync(int32_t fd, int64_t len);
void js_fs_truncate_sync(const char *path, int64_t len);
void js_fs_chmod_sync(const char *path, int32_t mode);
void js_fs_fchmod_sync(int32_t fd, int32_t mode);
void js_fs_lchmod_sync(const char *path, int32_t mode);
void js_fs_chown_sync(const char *path, int32_t uid, int32_t gid);
void js_fs_fchown_sync(int32_t fd, int32_t uid, int32_t gid);
void js_fs_lchown_sync(const char *path, int32_t uid, int32_t gid);
void js_fs_utimes_sync(const char *path, double atime, double mtime);
void js_fs_futimes_sync(int32_t fd, double atime, double mtime);
void js_fs_lutimes_sync(const char *path, double atime, double mtime);
void js_fs_link_sync(const char *existing_path, const char *new_path);
void js_fs_symlink_sync(const char *target, const char *path);
char *js_fs_readlink_sync(const char *path);
void js_fs_cp_sync(const char *src, const char *dest, uint8_t recursive);
typedef struct {
    double type;
    double bsize;
    double blocks;
    double bfree;
    double bavail;
    double files;
    double ffree;
} JSFsStatFs;
JSFsStatFs *js_fs_statfs_sync(const char *path);

// path.c
typedef struct {
    const char *root;
    const char *dir;
    const char *base;
    const char *ext;
    const char *name;
} JSPathParts;
const char *js_path_sep(int8_t mode);
const char *js_path_delimiter(int8_t mode);
bool js_path_is_absolute(const char *p, int8_t mode);
char *js_path_normalize(const char *p, int8_t mode);
char *js_path_join(const JSArray *parts, int8_t mode);
char *js_path_resolve(const JSArray *parts, int8_t mode);
char *js_path_dirname(const char *p, int8_t mode);
char *js_path_basename(const char *p, const char *suffix, int8_t mode);
char *js_path_extname(const char *p, int8_t mode);
JSPathParts *js_path_parse(const char *p, int8_t mode);
const char *js_path_part_root(const JSPathParts *pp);
const char *js_path_part_dir(const JSPathParts *pp);
const char *js_path_part_base(const JSPathParts *pp);
const char *js_path_part_ext(const JSPathParts *pp);
const char *js_path_part_name(const JSPathParts *pp);
char *js_path_format(const char *root, const char *dir, const char *base, const char *name, const char *ext, int8_t mode);
char *js_path_relative(const char *from, const char *to, int8_t mode);
char *js_path_to_namespaced_path(const char *p, int8_t mode);
bool js_path_matches_glob(const char *p, const char *pattern, int8_t mode);

// os.c
const char *js_os_eol(void);
const char *js_os_dev_null(void);
const char *js_os_platform(void);
const char *js_os_arch(void);
const char *js_os_type(void);
const char *js_os_machine(void);
char *js_os_release(void);
char *js_os_version(void);
const char *js_os_endianness(void);
char *js_os_hostname(void);
char *js_os_homedir(void);
char *js_os_tmpdir(void);
double js_os_totalmem(void);
double js_os_freemem(void);
double js_os_available_parallelism(void);
double js_os_uptime(void);
JSArray *js_os_loadavg(void);
double js_os_get_priority(int32_t pid);
void js_os_set_priority(int32_t pid, int32_t priority);
char *js_os_username(void);
double js_os_uid(void);
double js_os_gid(void);
char *js_os_shell(void);
typedef struct {
    const char *model;
    double speed;
    double user;
    double nice;
    double sys;
    double idle;
    double irq;
} JSOsCpu;
JSArray *js_os_cpus(void);
const char *js_os_cpu_model(const JSOsCpu *c);
double js_os_cpu_speed(const JSOsCpu *c);
double js_os_cpu_user(const JSOsCpu *c);
double js_os_cpu_nice(const JSOsCpu *c);
double js_os_cpu_sys(const JSOsCpu *c);
double js_os_cpu_idle(const JSOsCpu *c);
double js_os_cpu_irq(const JSOsCpu *c);
typedef struct {
    const char *name;
    const char *address;
    const char *netmask;
    const char *family;
    const char *mac;
    const char *cidr;
    uint8_t internal;
} JSOsNetIface;
JSArray *js_os_net_interfaces_raw(void);
const char *js_os_ni_name(const JSOsNetIface *n);
const char *js_os_ni_address(const JSOsNetIface *n);
const char *js_os_ni_netmask(const JSOsNetIface *n);
const char *js_os_ni_family(const JSOsNetIface *n);
const char *js_os_ni_mac(const JSOsNetIface *n);
const char *js_os_ni_cidr(const JSOsNetIface *n);
bool js_os_ni_internal(const JSOsNetIface *n);

// url.c
typedef struct {
    const char *href;
    const char *protocol;
    const char *origin;
    const char *username;
    const char *password;
    const char *host;
    const char *hostname;
    const char *port;
    const char *pathname;
    const char *search;
    const char *hash;
} JSUrl;
JSUrl *js_url_parse(const char *input, const char *base);
const char *js_url_href(const JSUrl *u);
const char *js_url_protocol(const JSUrl *u);
const char *js_url_origin(const JSUrl *u);
const char *js_url_username(const JSUrl *u);
const char *js_url_password(const JSUrl *u);
const char *js_url_host(const JSUrl *u);
const char *js_url_hostname(const JSUrl *u);
const char *js_url_port(const JSUrl *u);
const char *js_url_pathname(const JSUrl *u);
const char *js_url_search(const JSUrl *u);
const char *js_url_hash(const JSUrl *u);
char *js_url_resolve(const char *from, const char *to);
char *js_url_format(const char *protocol, const char *username, const char *password, const char *host, const char *hostname, const char *port, const char *pathname, const char *search, const char *hash);
char *js_url_file_url_to_path(const char *href);
JSUrl *js_url_path_to_file_url(const char *p);
char *js_url_domain_to_ascii(const char *domain);
char *js_url_domain_to_unicode(const char *domain);
typedef struct {
    JSArray *keys;
    JSArray *vals;
} JSUrlSearchParams;
JSUrlSearchParams *js_usp_new(const char *init);
void js_usp_append(JSUrlSearchParams *p, const char *key, const char *val);
const char *js_usp_get(const JSUrlSearchParams *p, const char *key);
bool js_usp_has(const JSUrlSearchParams *p, const char *key);
void js_usp_set(JSUrlSearchParams *p, const char *key, const char *val);
void js_usp_delete(JSUrlSearchParams *p, const char *key);
double js_usp_size(const JSUrlSearchParams *p);
char *js_usp_to_string(const JSUrlSearchParams *p);
typedef struct {
    const char *protocol;
    const char *hostname;
    const char *port;
    const char *pathname;
    const char *search;
    const char *hash;
} JSUrlPattern;
JSUrlPattern *js_urlpat_new(const char *protocol, const char *hostname, const char *port, const char *pathname, const char *search, const char *hash);
bool js_urlpat_test(const JSUrlPattern *p, const char *input, const char *base);

// buffer.c
typedef struct {
    uint8_t *data;
    int64_t length;
} JSBuffer;
JSBuffer *js_buffer_from_utf8(const char *str);
JSBuffer *js_buffer_from_string(const char *str, const char *encoding);
JSBuffer *js_buffer_alloc(int64_t size, int32_t fill);
JSBuffer *js_buffer_from_array(const JSArray *arr);
JSBuffer *js_buffer_from_buffer(const JSBuffer *src);
JSBuffer *js_buffer_concat(const JSArray *list);
double js_buffer_byte_length(const char *str, const char *encoding);
double js_buffer_compare(const JSBuffer *a, const JSBuffer *b);
double js_buffer_length(const JSBuffer *b);
double js_buffer_at(const JSBuffer *b, double idx_d);
void js_buffer_set(JSBuffer *b, double idx_d, double val_d);
JSBuffer *js_buffer_subarray(const JSBuffer *b, double start_d, uint8_t has_end, double end_d);
double js_buffer_copy(const JSBuffer *src, JSBuffer *dst, int64_t dst_start, int64_t src_start, uint8_t has_end, int64_t src_end);
void js_buffer_fill(JSBuffer *b, int32_t byte_val);
double js_buffer_write(JSBuffer *b, const char *str, int64_t offset, const char *encoding);
double js_buffer_index_of(const JSBuffer *b, const char *needle);
bool js_buffer_includes(const JSBuffer *b, const char *needle);
bool js_buffer_equals(const JSBuffer *a, const JSBuffer *b);
bool js_buffer_is_ascii(const JSBuffer *b);
bool js_buffer_is_utf8(const JSBuffer *b);
char *js_buffer_to_string(const JSBuffer *b, const char *encoding);
char *js_buffer_btoa(const char *str);
char *js_buffer_atob(const char *b64);
JSBuffer *js_buffer_transcode(const JSBuffer *src, const char *from_enc, const char *to_enc);
void js_print_buffer(const JSBuffer *b);
typedef struct {
    JSBuffer *data;
    const char *type;
    const char *name;
} JSBlob;
JSBlob *js_blob_new(const JSBuffer *data, const char *type, const char *name);
double js_blob_size(const JSBlob *bl);
const char *js_blob_type(const JSBlob *bl);
const char *js_blob_name(const JSBlob *bl);
JSBuffer *js_blob_bytes(const JSBlob *bl);
char *js_blob_text(const JSBlob *bl);
JSPromise *js_blob_bytes_promise(const JSBlob *bl);
JSPromise *js_blob_text_promise(const JSBlob *bl);
JSBlob *js_blob_slice(const JSBlob *bl, double start_d, uint8_t has_end, double end_d, const char *type);

// events.c
typedef struct JSEventEmitter JSEventEmitter;
typedef void (*JSEventInvokeFn)(void *fn_ptr, void *env_ptr, const void *payload);
JSEventEmitter *js_ee_new(void);
void js_ee_add(JSEventEmitter *ee, const char *event, void *fn_ptr, void *env_ptr, uint8_t once, uint8_t prepend);
void js_ee_remove(JSEventEmitter *ee, const char *event, void *fn_ptr, void *env_ptr);
void js_ee_remove_all(JSEventEmitter *ee, const char *event);
double js_ee_listener_count(JSEventEmitter *ee, const char *event);
JSArray *js_ee_event_names(JSEventEmitter *ee);
void js_ee_set_max_listeners(JSEventEmitter *ee, int32_t n);
double js_ee_get_max_listeners(JSEventEmitter *ee);
JSPromise *js_ee_once_promise(JSEventEmitter *ee, const char *event, int64_t val_size);
bool js_ee_emit(JSEventEmitter *ee, const char *event, const void *payload, int64_t payload_size, JSEventInvokeFn invoke);

// util.c
char *js_util_strip_vt(const char *str);
char *js_util_style_text(const char *style, const char *text);
char *js_util_format_args(const char *fmt, const JSArray *args);
const char *js_util_sys_err_name(int32_t code);
char *js_util_sys_err_message(int32_t code);
JSMap *js_util_parse_env(const char *content);
typedef struct {
    const char *type;
    const char *subtype;
    const char *essence;
} JSMimeType;
JSMimeType *js_util_mime_parse(const char *input);
const char *js_util_mime_type(const JSMimeType *mt);
const char *js_util_mime_subtype(const JSMimeType *mt);
const char *js_util_mime_essence(const JSMimeType *mt);

// crypto.c
typedef struct JSCryptoHash JSCryptoHash;
typedef struct JSCryptoHmac JSCryptoHmac;
typedef struct JSCryptoCipher JSCryptoCipher;
typedef struct {
    const char *name;
    const char *mode;
    double nid;
    double block_size;
    double iv_length;
    double key_length;
} JSCryptoCipherInfo;
JSCryptoHash *js_crypto_create_hash(const char *alg_name);
JSCryptoHash *js_crypto_hash_update_buf(JSCryptoHash *h, const JSBuffer *buf);
JSCryptoHash *js_crypto_hash_update_str(JSCryptoHash *h, const char *str, const char *enc);
JSCryptoHash *js_crypto_hash_copy(const JSCryptoHash *h);
JSBuffer *js_crypto_hash_digest_buf(JSCryptoHash *h);
char *js_crypto_hash_digest_str(JSCryptoHash *h, const char *enc);
JSBuffer *js_crypto_hash_oneshot_buf(const char *alg_name, const JSBuffer *data);
char *js_crypto_hash_oneshot_str(const char *alg_name, const JSBuffer *data, const char *enc);
JSArray *js_crypto_get_hashes(void);
JSCryptoHmac *js_crypto_create_hmac(const char *alg_name, const JSBuffer *key_buf);
JSCryptoHmac *js_crypto_hmac_update_buf(JSCryptoHmac *hm, const JSBuffer *buf);
JSCryptoHmac *js_crypto_hmac_update_str(JSCryptoHmac *hm, const char *str, const char *enc);
JSBuffer *js_crypto_hmac_digest_buf(JSCryptoHmac *hm);
char *js_crypto_hmac_digest_str(JSCryptoHmac *hm, const char *enc);
JSBuffer *js_crypto_random_bytes(double size_d);
JSBuffer *js_crypto_random_fill_sync(JSBuffer *buf, double offset_d, uint8_t has_size, double size_d);
char *js_crypto_random_uuid(void);
double js_crypto_random_int(double min_d, double max_d);
JSBuffer *js_crypto_pbkdf2_sync(const JSBuffer *pass_buf, const JSBuffer *salt_buf, double iter_d, double keylen_d, const char *alg_name);
JSBuffer *js_crypto_hkdf_sync(const char *alg_name, const JSBuffer *ikm_buf, const JSBuffer *salt_buf, const JSBuffer *info_buf, double keylen_d);
JSBuffer *js_crypto_scrypt_sync(const JSBuffer *pass_buf, const JSBuffer *salt_buf, double keylen_d, double n_d, double r_d, double p_d);
JSCryptoCipher *js_crypto_create_cipheriv(const char *alg, const JSBuffer *key_buf, const JSBuffer *iv_buf, uint8_t is_decipher);
void js_crypto_cipher_set_auto_padding(JSCryptoCipher *c, uint8_t enabled);
void js_crypto_cipher_set_aad(JSCryptoCipher *c, const JSBuffer *aad);
void js_crypto_cipher_set_auth_tag(JSCryptoCipher *c, const JSBuffer *tag);
JSBuffer *js_crypto_cipher_get_auth_tag(const JSCryptoCipher *c);
JSBuffer *js_crypto_cipher_update_buf(JSCryptoCipher *c, const JSBuffer *in_buf);
JSBuffer *js_crypto_cipher_final_buf(JSCryptoCipher *c);
JSArray *js_crypto_get_ciphers(void);
JSCryptoCipherInfo *js_crypto_get_cipher_info(const char *name);
const char *js_crypto_ci_name(const JSCryptoCipherInfo *ci);
const char *js_crypto_ci_mode(const JSCryptoCipherInfo *ci);
double js_crypto_ci_nid(const JSCryptoCipherInfo *ci);
double js_crypto_ci_block_size(const JSCryptoCipherInfo *ci);
double js_crypto_ci_iv_length(const JSCryptoCipherInfo *ci);
double js_crypto_ci_key_length(const JSCryptoCipherInfo *ci);
bool js_crypto_timing_safe_equal(const JSBuffer *a, const JSBuffer *b);
bool js_crypto_check_prime_u64(double val_d);
bool js_crypto_check_prime_str(const char *dec_str);
bool js_crypto_check_prime_buf(const JSBuffer *buf);

// child_process.c
typedef struct JSCpResult JSCpResult;
typedef struct JSChildProcess JSChildProcess;
typedef void (*JSCpExecInvokeFn)(void *fn_ptr, void *env_ptr, JSError *err, void *stdout_val, void *stderr_val);
JSCpResult *js_cp_spawn_sync(const char *command, const JSArray *args, const char *cwd, const JSBuffer *input, uint8_t use_shell, double timeout_ms_d);
double js_cp_res_pid(const JSCpResult *r);
JSBuffer *js_cp_res_stdout_buf(const JSCpResult *r);
JSBuffer *js_cp_res_stderr_buf(const JSCpResult *r);
char *js_cp_res_stdout_str(const JSCpResult *r, const char *enc);
char *js_cp_res_stderr_str(const JSCpResult *r, const char *enc);
double js_cp_res_status(const JSCpResult *r);
const char *js_cp_res_signal(const JSCpResult *r);
JSError *js_cp_res_error(const JSCpResult *r);
JSBuffer *js_cp_exec_sync_buf(const char *command, const JSArray *args, const char *cwd, const JSBuffer *input, uint8_t use_shell, double timeout_ms_d);
char *js_cp_exec_sync_str(const char *command, const JSArray *args, const char *cwd, const JSBuffer *input, uint8_t use_shell, double timeout_ms_d, const char *enc);
JSChildProcess *js_cp_spawn(const char *command, const JSArray *args, const char *cwd, uint8_t use_shell, double timeout_ms);
JSChildProcess *js_cp_exec_async(const char *command, const JSArray *args, const char *cwd, uint8_t use_shell, double timeout_ms, uint8_t enc_is_buf, const char *encoding, void *cb_fn, void *cb_env, JSCpExecInvokeFn cb_invoke);
double js_cp_pid(const JSChildProcess *cp);
double js_cp_exit_code(const JSChildProcess *cp);
bool js_cp_killed(const JSChildProcess *cp);
JSEventEmitter *js_cp_ee(JSChildProcess *cp);
JSEventEmitter *js_cp_stdout(JSChildProcess *cp);
JSEventEmitter *js_cp_stderr(JSChildProcess *cp);
bool js_cp_kill(JSChildProcess *cp, const char *signal_name);

// module.c
JSArray *js_module_builtin_modules(void);
bool js_module_is_builtin(const char *name);
JSArray *js_module_global_paths(void);
char *js_module_find_package_json(const char *specifier, const char *base);
const char *js_module_get_compile_cache_dir(void);
void js_module_noop(void);

#endif
