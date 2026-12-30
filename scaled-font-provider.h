#pragma once

#include "draw/internal/fontprovider.h"
#include "draw/types/fontstypes.h"
#include "engraving/dom/mscore.h"

// The Qt-free font engine uses 360-DPI metrics; engraving coordinates use 1200 DPI.
class ScaledFontProvider final : public muse::draw::FontProvider {
public:
    ScaledFontProvider() : FontProvider(nullptr) {}

    double lineSpacing(const muse::draw::Font& f) const override { return FontProvider::lineSpacing(f) * scale; }
    double xHeight(const muse::draw::Font& f) const override { return FontProvider::xHeight(f) * scale; }
    double height(const muse::draw::Font& f) const override { return FontProvider::height(f) * scale; }
    double capHeight(const muse::draw::Font& f) const override { return FontProvider::capHeight(f) * scale; }
    double ascent(const muse::draw::Font& f) const override { return FontProvider::ascent(f) * scale; }
    double descent(const muse::draw::Font& f) const override { return FontProvider::descent(f) * scale; }
    double horizontalAdvance(const muse::draw::Font& f, const muse::String& s) const override {
        return FontProvider::horizontalAdvance(f, s) * scale;
    }
    double horizontalAdvance(const muse::draw::Font& f, char32_t c) const override {
        return FontProvider::horizontalAdvance(f, c) * scale;
    }
    muse::RectF boundingRect(const muse::draw::Font& f, const muse::String& s) const override {
        return scaled(FontProvider::boundingRect(f, s));
    }
    muse::RectF boundingRect(const muse::draw::Font& f, char32_t c) const override {
        return scaled(FontProvider::boundingRect(f, c));
    }
    muse::RectF tightBoundingRect(const muse::draw::Font& f, const muse::String& s) const override {
        return scaled(FontProvider::tightBoundingRect(f, s));
    }

private:
    static constexpr double scale = mu::engraving::DPI / muse::draw::DPI;
    static muse::RectF scaled(const muse::RectF& r) {
        return muse::RectF(r.x() * scale, r.y() * scale, r.width() * scale, r.height() * scale);
    }
};
