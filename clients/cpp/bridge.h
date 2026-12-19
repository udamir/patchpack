#pragma once
#include <stdint.h>
#ifdef __cplusplus
extern "C" {
#endif
typedef struct pp_session pp_session;
pp_session *pp_create(void);
void pp_destroy(pp_session *);
enum pp_operation {
    PP_CONFIG,
    PP_RESET,
    PP_BIND,
    PP_ENCODE,
    PP_APPLY,
    PP_STATE,
    PP_PREPARE,
    PP_VALUE,
    PP_READ_VALUE,
    PP_SNAPSHOT,
    PP_LOCATION = 11,
    PP_DIRECT,
    PP_NUMBERS
};
// Result length or -1 on failure. Copy pp_data before another operation.
int32_t pp_call(pp_session *, int32_t operation, const uint8_t *, int32_t length);
int32_t pp_batch(pp_session *, const int32_t *pairs, int32_t count);
const uint8_t *pp_data(pp_session *);
// Optional session-owned scratch for runtimes without pinned arrays.
int32_t *pp_input(pp_session *, int32_t words);
#ifdef __cplusplus
}
#endif
