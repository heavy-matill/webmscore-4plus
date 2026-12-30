#pragma once

#include <cstdint>
#include <fstream>
#include <string>
#include <vector>

#include <ft2build.h>
#include FT_FREETYPE_H

#include "draw/internal/fontsdatabase.h"

class SmokeFontsDatabase final : public muse::draw::FontsDatabase {
public:
    bool addCustomFont(const uint8_t* bytes, size_t size, std::string& error) {
        FT_Library library = nullptr;
        FT_Face face = nullptr;
        if (FT_Init_FreeType(&library)) {
            error = "failed to initialize FreeType";
            return false;
        }
        if (FT_New_Memory_Face(library, bytes, size, 0, &face)) {
            FT_Done_FreeType(library);
            error = "invalid custom font";
            return false;
        }
        const std::string family = face->family_name ? face->family_name : "";
        const bool bold = (face->style_flags & FT_STYLE_FLAG_BOLD) != 0;
        const bool italic = (face->style_flags & FT_STYLE_FLAG_ITALIC) != 0;
        const bool supported = face->num_faces == 1 && FT_IS_SCALABLE(face)
                               && !family.empty() && muse::UtfCodec::isValidUtf8(family);
        FT_Done_Face(face);
        FT_Done_FreeType(library);
        if (!supported) {
            error = "unsupported custom font or font collection";
            return false;
        }
        const std::string path = "/tmp/webmscore-font-" + std::to_string(m_nextId++) + ".otf";
        std::ofstream file(path, std::ios::binary);
        file.write(reinterpret_cast<const char*>(bytes), size);
        file.close();
        if (!file) {
            error = "failed to store custom font";
            return false;
        }
        muse::draw::FontDataKey key(muse::draw::Font::FontFamily(family), bold, italic);
        for (auto& custom : m_custom) {
            if (custom.key == key) {
                custom.path = path;
                custom.bytes = muse::ByteArray(bytes, size);
                return true;
            }
        }
        m_custom.push_back({ key, path, muse::ByteArray(bytes, size) });
        return true;
    }

    muse::draw::FontDataKey actualFont(const muse::draw::FontDataKey& key,
                                       muse::draw::Font::Type type) const override {
        for (const auto& font : m_custom) if (font.key == key) return font.key;
        return FontsDatabase::actualFont(key, type);
    }
    std::vector<muse::draw::FontDataKey> substitutionFonts(muse::draw::Font::Type type) const override {
        auto result = FontsDatabase::substitutionFonts(type);
        if (type == muse::draw::Font::Type::Text || type == muse::draw::Font::Type::Unknown
            || type == muse::draw::Font::Type::Harmony) {
            for (const auto& font : m_custom) result.push_back(font.key);
        }
        return result;
    }
    muse::draw::FontData fontData(const muse::draw::FontDataKey& key,
                                  muse::draw::Font::Type type) const override {
        const auto actual = actualFont(key, type);
        for (const auto& font : m_custom) {
            if (font.key == actual) return { font.key, font.bytes };
        }
        return FontsDatabase::fontData(key, type);
    }
    muse::io::path_t fontPath(const muse::draw::FontDataKey& key,
                              muse::draw::Font::Type type) const override {
        const auto actual = actualFont(key, type);
        for (const auto& font : m_custom) if (font.key == actual) return font.path;
        return FontsDatabase::fontPath(key, type);
    }

private:
    struct CustomFont {
        muse::draw::FontDataKey key;
        muse::io::path_t path;
        muse::ByteArray bytes;
    };
    std::vector<CustomFont> m_custom;
    size_t m_nextId = 0;
};
