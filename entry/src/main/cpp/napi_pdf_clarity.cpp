#include "pdf_clarity.h"
#include <napi/native_api.h>
#include <cmath>
#include <cstdint>
#include <limits>

namespace {
bool Cancelled(const void* state)
{
    // SharedArrayBuffer 由调用参数持有；只在同步调用期间访问，与 ArkTS Atomics 共享标记。
    return __atomic_load_n(static_cast<const int32_t*>(state), __ATOMIC_SEQ_CST) != 0;
}
bool Integer(napi_env env, napi_value value, int& result)
{
    double number = 0;
    if (napi_get_value_double(env, value, &number) != napi_ok || !std::isfinite(number) || std::floor(number) != number ||
        number < 0 || number > std::numeric_limits<int>::max()) return false;
    result = static_cast<int>(number); return true;
}
napi_value Enhance(napi_env env, napi_callback_info info)
{
    size_t argc = 6;
    napi_value args[6]{};
    void* pixels = nullptr; void* signal = nullptr;
    size_t length = 0, signalLength = 0, signalOffset = 0;
    napi_typedarray_type signalType = napi_int32_array;
    napi_value signalBuffer = nullptr, signalBytes = nullptr;
    int width = 0, height = 0, mode = 0, signalByteLength = 0;
    bool useSimd = true, arrayBuffer = false;
    const char* invalid = nullptr;
    if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok || argc != 6) invalid = "CLARITY_ARGS";
    else if (napi_is_arraybuffer(env, args[0], &arrayBuffer) != napi_ok || !arrayBuffer ||
        napi_get_arraybuffer_info(env, args[0], &pixels, &length) != napi_ok || !pixels) invalid = "CLARITY_BUFFER";
    else if (!Integer(env, args[1], width) || !Integer(env, args[2], height) || !Integer(env, args[3], mode)) invalid = "CLARITY_DIMENSIONS";
    else if (napi_get_typedarray_info(env, args[4], &signalType, &signalLength, &signal, &signalBuffer, &signalOffset) != napi_ok ||
        !signal || signalType != napi_int32_array || (signalLength != 1 && signalLength != sizeof(int32_t)) ||
        napi_get_named_property(env, args[4], "byteLength", &signalBytes) != napi_ok || !Integer(env, signalBytes, signalByteLength) ||
        signalByteLength != static_cast<int>(sizeof(int32_t)) || reinterpret_cast<uintptr_t>(signal) % alignof(int32_t) != 0) invalid = "CLARITY_SIGNAL";
    else if (napi_get_value_bool(env, args[5], &useSimd) != napi_ok) invalid = "CLARITY_SIMD";
    if (invalid) { napi_throw_error(env, invalid, "Invalid native enhancement input"); return nullptr; }
    try {
        const auto timing = pdfclarity::Enhance(static_cast<uint8_t*>(pixels), length, width, height,
            static_cast<pdfclarity::Mode>(mode), {signal, Cancelled}, useSimd);
        napi_value result = nullptr, contrast = nullptr, sharpen = nullptr, simd = nullptr;
        if (napi_create_object(env, &result) != napi_ok || napi_create_double(env, timing.contrastMs, &contrast) != napi_ok ||
            napi_create_double(env, timing.sharpenMs, &sharpen) != napi_ok || napi_get_boolean(env, timing.simd, &simd) != napi_ok ||
            napi_set_named_property(env, result, "contrastMs", contrast) != napi_ok ||
            napi_set_named_property(env, result, "sharpenMs", sharpen) != napi_ok || napi_set_named_property(env, result, "simd", simd) != napi_ok) {
            napi_throw_error(env, "CLARITY_RESULT", "Cannot return enhancement result"); return nullptr;
        }
        return result;
    } catch (const pdfclarity::Cancelled&) {
        napi_throw_error(env, "CLARITY_CANCELLED", "Clarity request cancelled");
    } catch (...) {
        napi_throw_error(env, "CLARITY_FAILED", "Native enhancement failed");
    }
    return nullptr;
}
napi_value Init(napi_env env, napi_value exports)
{
    napi_property_descriptor descriptor = {"enhance", nullptr, Enhance, nullptr, nullptr, nullptr, napi_default, nullptr};
    if (napi_define_properties(env, exports, 1, &descriptor) != napi_ok) return nullptr;
    return exports;
}
napi_module module = {1, 0, nullptr, Init, "pdf_clarity", nullptr, {0}};
} // namespace
extern "C" __attribute__((constructor)) void RegisterPdfClarity() { napi_module_register(&module); }
