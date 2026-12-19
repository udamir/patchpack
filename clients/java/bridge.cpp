#include "../cpp/bridge.h"
#include <jni.h>
extern "C" {
JNIEXPORT jlong JNICALL Java_patchpack_PatchPack_create(JNIEnv *, jclass) {
    return reinterpret_cast<jlong>(pp_create());
}
JNIEXPORT void JNICALL Java_patchpack_PatchPack_destroy(JNIEnv *, jclass, jlong h) {
    pp_destroy(reinterpret_cast<pp_session *>(h));
}
JNIEXPORT jbyteArray JNICALL Java_patchpack_PatchPack_run(JNIEnv *e, jclass, jlong h, jint op,
                                                          jbyteArray data, jintArray pairs) {
    auto *s = reinterpret_cast<pp_session *>(h);
    int len;
    if (pairs) {
        auto p = e->GetIntArrayElements(pairs, nullptr);
        if (!p)
            return nullptr;
        len = pp_batch(s, p, e->GetArrayLength(pairs));
        e->ReleaseIntArrayElements(pairs, p, JNI_ABORT);
    } else {
        auto p = data ? e->GetByteArrayElements(data, nullptr) : nullptr;
        if (data && !p)
            return nullptr;
        len = pp_call(s, op, reinterpret_cast<uint8_t *>(p), data ? e->GetArrayLength(data) : 0);
        if (p)
            e->ReleaseByteArrayElements(data, p, JNI_ABORT);
    }
    if (len < 0) {
        e->ThrowNew(e->FindClass("java/lang/IllegalArgumentException"), "Invalid PatchPack data or session");
        return nullptr;
    }
    if (op == 0 || op == 2 || op == 4)
        return nullptr;
    auto result = e->NewByteArray(len);
    if (result && len)
        e->SetByteArrayRegion(result, 0, len, reinterpret_cast<const jbyte *>(pp_data(s)));
    return result;
}
}
