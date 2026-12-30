#pragma once

#include <cstdint>
#include <cstring>
#include <memory>
#include <vector>

#include <emscripten.h>
#include <zlib.h>

#include "draw/iimageprovider.h"
#include "global/icryptographichash.h"

EM_JS(void, smokeImageHash, (const uint8_t* data, size_t size, uint8_t* result), {
    const hash = Module['resourceHash'](HEAPU8.subarray(data, data + size));
    if (!(hash instanceof Uint8Array) || hash.length !== 16) throw new Error('Invalid image resource identifier');
    HEAPU8.set(hash, result);
});

class SmokeImageHash final : public muse::ICryptographicHash {
public:
    muse::ByteArray hash(const muse::ByteArray& data, Algorithm algorithm) const override {
        if (algorithm != Algorithm::Md4) unsupportedSmokeOperation("image identifier algorithm");
        muse::ByteArray result(16);
        smokeImageHash(data.constData(), data.size(), result.data());
        return result;
    }
};

inline bool smokePngSize(const muse::ByteArray& bytes, muse::Size& size)
{
    const auto* data = bytes.constData();
    const size_t length = bytes.size();
    static const uint8_t signature[] = { 137, 80, 78, 71, 13, 10, 26, 10 };
    if (length < 33 || std::memcmp(data, signature, sizeof(signature))) return false;
    const auto u32 = [](const uint8_t* p) {
        return (uint32_t(p[0]) << 24) | (uint32_t(p[1]) << 16) | (uint32_t(p[2]) << 8) | uint32_t(p[3]);
    };
    size_t position = 8;
    uint32_t width = 0, height = 0;
    int channels = 0;
    bool header = false, imageData = false, dataEnded = false, ended = false;
    std::vector<uint8_t> compressed;
    while (position + 12 <= length) {
        const uint32_t chunkLength = u32(data + position);
        if (chunkLength > length - position - 12) return false;
        const uint8_t* type = data + position + 4;
        const uint8_t* content = data + position + 8;
        const uint32_t expectedCrc = u32(content + chunkLength);
        if (crc32(0, type, chunkLength + 4) != expectedCrc) return false;
        if (!header) {
            if (std::memcmp(type, "IHDR", 4) || chunkLength != 13) return false;
            width = u32(content);
            height = u32(content + 4);
            if (!width || !height || width > 4096 || height > 4096 || content[8] != 8
                || content[10] || content[11] || content[12]) return false;
            switch (content[9]) {
            case 0: channels = 1; break;
            case 2: channels = 3; break;
            case 4: channels = 2; break;
            case 6: channels = 4; break;
            default: return false;
            }
            header = true;
        } else if (!std::memcmp(type, "IDAT", 4)) {
            if (dataEnded || compressed.size() + chunkLength > 64 * 1024 * 1024) return false;
            compressed.insert(compressed.end(), content, content + chunkLength);
            imageData = true;
        } else {
            if (imageData) dataEnded = true;
            if (!std::memcmp(type, "IEND", 4)) {
                if (chunkLength || !imageData || position + 12 != length) return false;
                ended = true;
                break;
            }
            if (!std::memcmp(type, "PLTE", 4)) {
                if (imageData || !chunkLength || chunkLength % 3 || chunkLength > 768) return false;
            } else if (!(type[0] & 0x20)) {
                return false;
            }
        }
        position += size_t(chunkLength) + 12;
    }
    if (!ended || compressed.empty()) return false;
    const size_t stride = size_t(width) * size_t(channels) + 1;
    const size_t rawSize = stride * height;
    if (rawSize > 64 * 1024 * 1024) return false;
    std::vector<uint8_t> raw(rawSize);
    z_stream stream {};
    stream.next_in = compressed.data();
    stream.avail_in = static_cast<uInt>(compressed.size());
    stream.next_out = raw.data();
    stream.avail_out = static_cast<uInt>(raw.size());
    if (inflateInit(&stream) != Z_OK) return false;
    const int status = inflate(&stream, Z_FINISH);
    const bool valid = status == Z_STREAM_END && stream.total_in == compressed.size() && stream.total_out == rawSize;
    inflateEnd(&stream);
    if (!valid) return false;
    for (size_t row = 0; row < height; ++row) if (raw[row * stride] > 4) return false;
    size = muse::Size(width, height);
    return true;
}

class SmokeImageProvider final : public muse::draw::IImageProvider {
public:
    std::shared_ptr<muse::draw::Pixmap> createPixmap(const muse::ByteArray& data) const override {
        muse::Size size;
        if (!smokePngSize(data, size)) unsupportedSmokeOperation("unsupported image");
        return std::make_shared<muse::draw::Pixmap>(data, size);
    }
    std::shared_ptr<muse::draw::Pixmap> createPixmap(int, int, int, const muse::draw::Color&) const override {
        unsupportedSmokeOperation("creating image");
    }
    muse::draw::Pixmap scaled(const muse::draw::Pixmap& origin, const muse::Size& size) const override {
        return muse::draw::Pixmap(origin.data(), size);
    }
    muse::draw::IPaintProviderPtr painterForImage(std::shared_ptr<muse::draw::Pixmap>) override {
        unsupportedSmokeOperation("painting image");
    }
    void saveAsPng(std::shared_ptr<muse::draw::Pixmap>, muse::io::IODevice*) override {
        unsupportedSmokeOperation("saving image");
    }
};
