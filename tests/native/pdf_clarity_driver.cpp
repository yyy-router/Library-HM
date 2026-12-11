#include "pdf_clarity.h"
#include <algorithm>
#include <array>
#include <cstdlib>
#include <iostream>
#include <string>
#include <vector>
#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#endif

namespace {
struct Probe { int remaining; };
bool Cancel(const void* context) { return --const_cast<Probe*>(static_cast<const Probe*>(context))->remaining <= 0; }
int SelfTest()
{
    constexpr std::array<int, 12> sizes = {1, 2, 3, 5, 7, 8, 9, 13, 16, 17, 31, 65};
    uint32_t random = 0x17e34ab1; int cases = 0;
    for (int width : sizes) for (int height : sizes) for (int kind = 0; kind < 4; ++kind) {
        std::vector<uint8_t> input(static_cast<size_t>(width) * height * 4);
        for (size_t index = 0; index < input.size(); index += 4) {
            random ^= random << 13; random ^= random >> 17; random ^= random << 5;
            const uint8_t value = random % 5 == 0 ? 140 + random % 32 : 225 + random % 20;
            input[index] = value; input[index + 1] = kind == 1 ? random >> 8 : value;
            input[index + 2] = kind == 1 ? random >> 16 : value;
            input[index + 3] = kind == 2 ? random >> 24 : 255;
        }
        if (kind == 3) input[1] ^= 1;
        for (auto mode : {pdfclarity::Mode::Light, pdfclarity::Mode::Standard}) {
            auto scalar = input, simd = input;
            pdfclarity::Enhance(scalar.data(), scalar.size(), width, height, mode, {}, false);
            pdfclarity::Enhance(simd.data(), simd.size(), width, height, mode, {}, true);
            if (scalar != simd) throw std::runtime_error("Scalar and SIMD outputs differ");
            ++cases;
        }
    }
    std::cout << "{\"cases\":" << cases << ",\"simd\":" << (pdfclarity::SimdAvailable() ? "true" : "false") << "}";
    return 0;
}
} // namespace
int main(int argc, char** argv)
{
#ifdef _WIN32
    _setmode(_fileno(stdin), _O_BINARY); _setmode(_fileno(stdout), _O_BINARY);
#endif
    try {
        if (argc == 2 && std::string(argv[1]) == "--self-test") return SelfTest();
        if (argc != 6) throw std::runtime_error("Expected dimensions, mode, SIMD and cancellation count");
        const int width = std::stoi(argv[1]), height = std::stoi(argv[2]), mode = std::stoi(argv[3]);
        if (width < 1 || height < 1 || width > 4096 || height > 4096) throw std::runtime_error("Invalid dimensions");
        std::vector<uint8_t> pixels(static_cast<size_t>(width) * height * 4);
        std::cin.read(reinterpret_cast<char*>(pixels.data()), pixels.size());
        if (std::cin.gcount() != static_cast<std::streamsize>(pixels.size())) throw std::runtime_error("Incomplete pixels");
        Probe probe{std::stoi(argv[5])};
        pdfclarity::Cancellation cancellation{&probe, probe.remaining > 0 ? Cancel : nullptr};
        const auto timing = pdfclarity::Enhance(pixels.data(), pixels.size(), width, height,
            static_cast<pdfclarity::Mode>(mode), cancellation, std::stoi(argv[4]) != 0);
        std::cout.write(reinterpret_cast<const char*>(pixels.data()), pixels.size());
        std::cerr << "{\"contrastMs\":" << timing.contrastMs << ",\"sharpenMs\":" << timing.sharpenMs << "}";
        return 0;
    } catch (const pdfclarity::Cancelled&) { std::cerr << "cancelled"; return 3; }
    catch (const std::exception& error) { std::cerr << error.what(); return 2; }
}
