#include "pdf_clarity.h"

#include <algorithm>
#include <array>
#include <chrono>
#include <cmath>
#include <cstring>
#include <vector>

#if defined(__aarch64__) && defined(__ARM_NEON)
#include <arm_neon.h>
#define PDF_CLARITY_NEON 1
#endif

namespace pdfclarity {
namespace {
using Clock = std::chrono::steady_clock;
constexpr int MAX_SIDE = 3072;
constexpr size_t MAX_PIXELS = 3 * 1024 * 1024;
constexpr std::array<int, 7> STANDARD = {1, 6, 15, 20, 15, 6, 1};
constexpr std::array<int, 5> LIGHT = {1, 4, 6, 4, 1};

double Milliseconds(Clock::time_point start, Clock::time_point end)
{
    return std::chrono::duration<double, std::milli>(end - start).count();
}

int Percentile(const std::array<uint32_t, 256>& histogram, double target)
{
    uint32_t total = 0;
    for (int value = 0; value < 256; ++value) {
        total += histogram[value];
        if (total >= target) return value;
    }
    return 255;
}

void Contrast(uint8_t* pixels, size_t length, Mode mode, const Cancellation& cancellation)
{
    std::array<uint32_t, 256> histogram{};
    uint32_t opaque = 0, neutral = 0;
    for (size_t index = 0; index < length; index += 4) {
        if ((index & 65535) == 0) cancellation.Check();
        if (pixels[index + 3] != 255) continue;
        ++opaque;
        const int red = pixels[index], green = pixels[index + 1], blue = pixels[index + 2];
        if (red == green && red == blue) { ++histogram[red]; ++neutral; continue; }
        const int low = std::min({red, green, blue}), high = std::max({red, green, blue});
        if (high - low > 24) continue;
        ++histogram[(low + high + 1) / 2]; ++neutral;
    }
    if (neutral < 64 || neutral * 3 < opaque * 2) return;
    const int black = Percentile(histogram, neutral * 0.02), white = Percentile(histogram, neutral * 0.95);
    if (white < 180 || white - black < 24) return;
    uint32_t paper = 0;
    for (int value = white - 18; value < 256; ++value) paper += histogram[value];
    if (paper < neutral * 0.5) return;
    const bool standard = mode == Mode::Standard;
    const int lower = std::min(black, standard ? 96 : 48);
    const double gain = std::min(standard ? 1.75 : 1.3, 255.0 / (white - lower));
    std::array<uint8_t, 256> curve{};
    for (int value = 0; value < 256; ++value) {
        curve[value] = static_cast<uint8_t>(std::floor(std::clamp(255 + (value - white) * gain, 0.0, 255.0) + 0.5));
    }
    for (size_t index = 0; index < length; index += 4) {
        if ((index & 65535) == 0) cancellation.Check();
        if (pixels[index + 3] != 255) continue;
        const int red = pixels[index], green = pixels[index + 1], blue = pixels[index + 2];
        if (red == green && red == blue) {
            pixels[index] = pixels[index + 1] = pixels[index + 2] = curve[red]; continue;
        }
        const int chroma = std::max({red, green, blue}) - std::min({red, green, blue});
        const double weight = std::clamp((48.0 - chroma) / 24, 0.0, 1.0);
        if (weight == 0) continue;
        for (int channel = 0; channel < 3; ++channel) {
            const int value = pixels[index + channel];
            pixels[index + channel] = static_cast<uint8_t>(std::floor(value + (curve[value] - value) * weight + 0.5));
        }
    }
}

template<int CHANNELS, size_t LENGTH>
void Horizontal(const uint8_t* bytes, int width, int y, uint16_t* target, const std::array<int, LENGTH>& kernel, bool simd)
{
    constexpr int radius = LENGTH / 2;
    const uint8_t* row = bytes + static_cast<size_t>(y) * width * 4;
    const auto scalar = [&](int x) {
        for (int channel = 0; channel < CHANNELS; ++channel) {
            uint16_t sum = 0;
            for (size_t index = 0; index < LENGTH; ++index) {
                sum += row[std::clamp(x + static_cast<int>(index) - radius, 0, width - 1) * 4 + channel] * kernel[index];
            }
            target[x * CHANNELS + channel] = sum;
        }
    };
    int x = 0;
    for (; x < std::min(radius, width); ++x) scalar(x);
#if PDF_CLARITY_NEON
    if (simd) {
        for (; x + 8 <= width - radius; x += 8) {
            uint16x8_t red = vdupq_n_u16(0), green = red, blue = red;
            for (size_t index = 0; index < LENGTH; ++index) {
                const auto sample = vld4_u8(row + (x + static_cast<int>(index) - radius) * 4);
                const auto weight = vdup_n_u8(static_cast<uint8_t>(kernel[index]));
                red = vmlal_u8(red, sample.val[0], weight);
                if constexpr (CHANNELS == 3) {
                    green = vmlal_u8(green, sample.val[1], weight);
                    blue = vmlal_u8(blue, sample.val[2], weight);
                }
            }
            if constexpr (CHANNELS == 1) vst1q_u16(target + x, red);
            else {
                uint16x8x3_t values; values.val[0] = red; values.val[1] = green; values.val[2] = blue;
                vst3q_u16(target + x * 3, values);
            }
        }
    }
#else
    (void)simd;
#endif
    for (; x < width; ++x) scalar(x);
}

template<int CHANNELS, size_t LENGTH>
void Sharpen(uint8_t* pixels, int width, int height, const std::array<int, LENGTH>& kernel,
    const Cancellation& cancellation, bool simd)
{
    constexpr int radius = LENGTH / 2;
    constexpr int sum = LENGTH == 7 ? 64 : 16, divisor = sum * sum, denominator = divisor * 2;
    constexpr int amount = LENGTH == 7 ? 3 : 2, maxChange = LENGTH == 7 ? 24 : 16;
    const int rowSize = width * CHANNELS;
    std::vector<uint16_t> storage(static_cast<size_t>(rowSize) * LENGTH);
    std::array<uint16_t*, LENGTH> rows{};
    for (size_t index = 0; index < LENGTH; ++index) {
        rows[index] = storage.data() + index * rowSize;
        Horizontal<CHANNELS>(pixels, width, std::clamp(static_cast<int>(index) - radius, 0, height - 1), rows[index], kernel, simd);
    }
    for (int y = 0; y < height; ++y) {
        if ((y & 31) == 0) cancellation.Check();
        const auto update = [&](int index, uint32_t blurred) {
            const int pixel = (y * width + index / CHANNELS) * 4, channel = index % CHANNELS;
            if (pixels[pixel + 3] != 255) return;
            const int value = pixels[pixel + channel], difference = value * divisor - static_cast<int>(blurred);
            if (difference > -2 * divisor && difference < 2 * divisor) return;
            const int adjustment = std::clamp(difference * amount, -maxChange * denominator, maxChange * denominator);
            // 分母是 2 的幂；正数整数除法等于 JS Math.round，负数最终都钳制为 0。
            const auto enhanced = static_cast<uint8_t>(std::clamp((value * denominator + adjustment + denominator / 2) / denominator, 0, 255));
            pixels[pixel + channel] = enhanced;
            if constexpr (CHANNELS == 1) pixels[pixel + 1] = pixels[pixel + 2] = enhanced;
        };
        int index = 0;
#if PDF_CLARITY_NEON
        if (simd) {
            for (; index + 8 <= rowSize; index += 8) {
                uint32x4_t low = vdupq_n_u32(0), high = low;
                for (size_t row = 0; row < LENGTH; ++row) {
                    const auto values = vld1q_u16(rows[row] + index);
                    low = vmlal_n_u16(low, vget_low_u16(values), kernel[row]);
                    high = vmlal_n_u16(high, vget_high_u16(values), kernel[row]);
                }
                std::array<uint32_t, 8> blurred{};
                vst1q_u32(blurred.data(), low); vst1q_u32(blurred.data() + 4, high);
                for (int lane = 0; lane < 8; ++lane) update(index + lane, blurred[lane]);
            }
        }
#endif
        for (; index < rowSize; ++index) {
            uint32_t blurred = 0;
            for (size_t row = 0; row < LENGTH; ++row) blurred += rows[row][index] * kernel[row];
            update(index, blurred);
        }
        auto* scratch = rows[0];
        for (size_t row = 0; row + 1 < LENGTH; ++row) rows[row] = rows[row + 1];
        if (y + radius + 1 < height) Horizontal<CHANNELS>(pixels, width, y + radius + 1, scratch, kernel, simd);
        else std::memcpy(scratch, rows[LENGTH - 2], static_cast<size_t>(rowSize) * sizeof(uint16_t));
        rows[LENGTH - 1] = scratch;
    }
}

template<size_t LENGTH>
void Unsharp(uint8_t* pixels, size_t length, int width, int height, const std::array<int, LENGTH>& kernel,
    const Cancellation& cancellation, bool simd)
{
    bool monochrome = true;
    for (size_t index = 0; index < length; index += 4) {
        if ((index & 65535) == 0) cancellation.Check();
        if (pixels[index] != pixels[index + 1] || pixels[index] != pixels[index + 2]) { monochrome = false; break; }
    }
    if (monochrome) Sharpen<1>(pixels, width, height, kernel, cancellation, simd);
    else Sharpen<3>(pixels, width, height, kernel, cancellation, simd);
}
} // namespace

void Cancellation::Check() const { if (probe && probe(state)) throw Cancelled(); }
bool SimdAvailable()
{
#if PDF_CLARITY_NEON
    return true;
#else
    return false;
#endif
}
Timing Enhance(uint8_t* pixels, size_t length, int width, int height, Mode mode, const Cancellation& cancellation, bool useSimd)
{
    if (!pixels || width < 1 || height < 1 || width > MAX_SIDE || height > MAX_SIDE ||
        static_cast<size_t>(width) * height > MAX_PIXELS || length != static_cast<size_t>(width) * height * 4 ||
        (mode != Mode::Off && mode != Mode::Light && mode != Mode::Standard)) throw std::invalid_argument("Invalid sharpening input");
    cancellation.Check();
    Timing timing;
    if (mode == Mode::Off) return timing;
    const auto start = Clock::now();
    Contrast(pixels, length, mode, cancellation);
    const auto contrasted = Clock::now();
    timing.simd = useSimd && SimdAvailable();
    if (mode == Mode::Standard) Unsharp(pixels, length, width, height, STANDARD, cancellation, timing.simd);
    else Unsharp(pixels, length, width, height, LIGHT, cancellation, timing.simd);
    cancellation.Check();
    timing.contrastMs = Milliseconds(start, contrasted); timing.sharpenMs = Milliseconds(contrasted, Clock::now());
    return timing;
}
} // namespace pdfclarity
