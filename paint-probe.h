#pragma once

#include <cstdlib>
#include <iostream>
#include <map>
#include <string>
#include <vector>

#include "draw/ipaintprovider.h"

// Diagnostic only: this provider counts operations and does not render them.
class PaintProbe final : public muse::draw::IPaintProvider {
public:
    std::map<std::string, size_t> counts;

    bool isActive() const override { return m_active; }
    void beginTarget(const std::string&) override { m_active = true; }
    void beforeEndTargetHook(muse::draw::Painter*) override {}
    bool endTarget(bool = false) override { m_active = false; return true; }
    void beginObject(const std::string&) override {}
    void endObject() override {}
    void setAntialiasing(bool) override {}
    void setCompositionMode(muse::draw::CompositionMode) override { ++counts["composition"]; }
    void setWindow(const muse::RectF&) override {}
    void setViewport(const muse::RectF&) override {}

    void setFont(const muse::draw::Font& font) override { m_state.font = font; }
    const muse::draw::Font& font() const override { return m_state.font; }
    void setPen(const muse::draw::Pen& pen) override { m_state.pen = pen; }
    void setNoPen() override { m_state.pen = muse::draw::Pen(muse::draw::PenStyle::NoPen); }
    const muse::draw::Pen& pen() const override { return m_state.pen; }
    void setBrush(const muse::draw::Brush& brush) override { m_state.brush = brush; }
    const muse::draw::Brush& brush() const override { return m_state.brush; }
    void save() override { m_states.push_back(m_state); }
    void restore() override {
        if (m_states.empty()) {
            std::cerr << "unbalanced paint state restore\n";
            std::abort();
        }
        m_state = m_states.back();
        m_states.pop_back();
    }

    double deviceLogicalDpi() const override { return 1200; }
    void setTransform(const muse::draw::Transform& transform) override { m_state.transform = transform; }
    const muse::draw::Transform& transform() const override { return m_state.transform; }

    void drawPath(const muse::draw::PainterPath&) override { ++counts["path"]; }
    void drawPolygon(const muse::PointF*, size_t, muse::draw::PolygonMode) override { ++counts["polygon"]; }
    void drawText(const muse::PointF&, const muse::String&) override { ++counts["text"]; }
    void drawText(const muse::RectF&, int, const muse::String&) override { ++counts["rect-text"]; }
    void drawTextWorkaround(const muse::draw::Font&, const muse::PointF&, const muse::String&) override { ++counts["workaround-text"]; }
    void drawSymbol(const muse::PointF&, char32_t) override { ++counts["symbol"]; }
    void drawPixmap(const muse::PointF&, const muse::draw::Pixmap&) override { ++counts["pixmap"]; }
    void drawTiledPixmap(const muse::RectF&, const muse::draw::Pixmap&, const muse::PointF&) override { ++counts["tiled-pixmap"]; }

    bool hasClipping() const override { return m_state.clipEnabled && m_state.hasClip; }
    void setClipRect(const muse::RectF&) override {
        ++counts["clip"];
        m_state.hasClip = true;
        m_state.clipEnabled = true;
    }
    void setMask(const muse::RectF&, const std::vector<muse::RectF>& rects) override {
        ++counts["mask"];
        m_state.hasClip = !rects.empty();
        m_state.clipEnabled = !rects.empty();
    }
    void setClipping(bool enabled) override { m_state.clipEnabled = enabled; }

private:
    struct State {
        muse::draw::Font font;
        muse::draw::Pen pen;
        muse::draw::Brush brush { muse::draw::BrushStyle::NoBrush };
        muse::draw::Transform transform;
        bool hasClip = false;
        bool clipEnabled = false;
    };
    State m_state;
    std::vector<State> m_states;
    bool m_active = false;
};
