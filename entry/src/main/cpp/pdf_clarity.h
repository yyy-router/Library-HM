#pragma once

#include <cstddef>
#include <cstdint>
#include <stdexcept>

namespace pdfclarity {
enum class Mode { Off = 0, Light = 1, Standard = 2 };
struct Cancellation {
    const void* state = nullptr;
    bool (*probe)(const void*) = nullptr;
    void Check() const;
};
class Cancelled final : public std::runtime_error {
public:
    Cancelled() : std::runtime_error("Clarity request cancelled") {}
};
struct Timing {
    double contrastMs = 0;
    double sharpenMs = 0;
    bool simd = false;
};
bool SimdAvailable();
Timing Enhance(uint8_t* pixels, size_t length, int width, int height, Mode mode,
    const Cancellation& cancellation = {}, bool useSimd = true);
} // namespace pdfclarity
