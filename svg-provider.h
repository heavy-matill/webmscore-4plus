#pragma once

#include <cmath>
#include <iomanip>
#include <locale>
#include <map>
#include <set>
#include <sstream>
#include <string>
#include <vector>

#include <ft2build.h>
#include FT_FREETYPE_H

#include "draw/ipaintprovider.h"
#include "draw/fontmetrics.h"
#include "draw/internal/ifontsdatabase.h"

class SvgProvider final : public muse::draw::IPaintProvider {
public:
    explicit SvgProvider(const muse::draw::IFontsDatabase* fonts) : m_fonts(fonts) {
        m_body.imbue(std::locale::classic());
        m_defs.imbue(std::locale::classic());
        m_body << std::setprecision(12);
        m_defs << std::setprecision(12);
        if (FT_Init_FreeType(&m_library)) fail("font initialization");
    }
    ~SvgProvider() override {
        for (auto& entry : m_fontFaces) FT_Done_Face(entry.second.face);
        if (m_library) FT_Done_FreeType(m_library);
    }

    const std::string& error() const { return m_error; }
    std::string svg(double width, double height) const {
        std::ostringstream result;
        result.imbue(std::locale::classic());
        result << std::setprecision(12)
               << "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"" << width / 1200
               << "in\" height=\"" << height / 1200 << "in\" viewBox=\"0 0 "
               << width << " " << height << "\"><defs><style>" << m_fontsCss
               << "</style>" << m_defs.str() << "</defs>" << m_body.str() << "</svg>";
        return result.str();
    }

    bool isActive() const override { return m_active; }
    void beginTarget(const std::string&) override { m_active = true; }
    void beforeEndTargetHook(muse::draw::Painter*) override {}
    bool endTarget(bool = false) override { m_active = false; return m_error.empty(); }
    void beginObject(const std::string&) override {}
    void endObject() override {}
    void setAntialiasing(bool) override {}
    void setCompositionMode(muse::draw::CompositionMode mode) override {
        if (mode != muse::draw::CompositionMode::SourceOver) fail("composition mode");
    }
    void setWindow(const muse::RectF&) override {}
    void setViewport(const muse::RectF&) override {}
    void setFont(const muse::draw::Font& value) override { m_state.font = value; }
    const muse::draw::Font& font() const override { return m_state.font; }
    void setPen(const muse::draw::Pen& value) override { m_state.pen = value; }
    void setNoPen() override { m_state.pen = muse::draw::Pen(muse::draw::PenStyle::NoPen); }
    const muse::draw::Pen& pen() const override { return m_state.pen; }
    void setBrush(const muse::draw::Brush& value) override { m_state.brush = value; }
    const muse::draw::Brush& brush() const override { return m_state.brush; }
    void save() override { m_stack.push_back(m_state); }
    void restore() override {
        if (m_stack.empty()) { fail("unbalanced paint state"); return; }
        m_state = m_stack.back();
        m_stack.pop_back();
    }
    double deviceLogicalDpi() const override { return 1200; }
    void setTransform(const muse::draw::Transform& value) override {
        if (value.m13() != 0 || value.m23() != 0 || value.m33() != 1 ||
            !std::isfinite(value.m11()) || !std::isfinite(value.m12()) ||
            !std::isfinite(value.m21()) || !std::isfinite(value.m22()) ||
            !std::isfinite(value.dx()) || !std::isfinite(value.dy())) fail("invalid transform");
        m_state.transform = value;
    }
    const muse::draw::Transform& transform() const override { return m_state.transform; }

    void drawPath(const muse::draw::PainterPath& path) override {
        if (!m_error.empty()) return;
        std::ostringstream d;
        d.imbue(std::locale::classic());
        d << std::setprecision(12);
        using Type = muse::draw::PainterPath::ElementType;
        for (size_t i = 0; i < path.elementCount(); ++i) {
            const auto e = path.elementAt(i);
            if (e.type == Type::MoveToElement) d << "M" << e.x << " " << e.y;
            else if (e.type == Type::LineToElement) d << "L" << e.x << " " << e.y;
            else if (e.type == Type::CurveToElement && i + 2 < path.elementCount()) {
                const auto e2 = path.elementAt(++i);
                const auto e3 = path.elementAt(++i);
                if (e2.type != Type::CurveToDataElement || e3.type != Type::CurveToDataElement) {
                    fail("malformed path"); return;
                }
                d << "C" << e.x << " " << e.y << " " << e2.x << " " << e2.y << " " << e3.x << " " << e3.y;
            } else { fail("malformed path"); return; }
        }
        openElement();
        m_body << "<path d=\"" << d.str() << "\" fill-rule=\""
               << (path.fillRule() == muse::draw::PainterPath::FillRule::OddEvenFill ? "evenodd" : "nonzero") << "\"";
        style(false);
        m_body << "/>";
        closeElement();
    }
    void drawPolygon(const muse::PointF* points, size_t count, muse::draw::PolygonMode mode) override {
        if (!m_error.empty()) return;
        openElement();
        const bool line = mode == muse::draw::PolygonMode::Polyline;
        m_body << (line ? "<polyline points=\"" : "<polygon points=\"");
        for (size_t i = 0; i < count; ++i) m_body << points[i].x() << "," << points[i].y() << " ";
        m_body << "\" fill-rule=\"" << (mode == muse::draw::PolygonMode::OddEven ? "evenodd" : "nonzero") << "\"";
        style(line);
        m_body << "/>";
        closeElement();
    }
    void drawText(const muse::PointF& point, const muse::String& text) override {
        if (!m_error.empty() || text.empty()) return;
        if (m_state.pen.style() == muse::draw::PenStyle::NoPen) return;
        const std::string value = text.toStdString();
        for (char32_t code : text.toStdU32String()) {
            if (code < 32 || (code >= 0xd800 && code <= 0xdfff) ||
                code == 0xfffe || code == 0xffff || code > 0x10ffff) {
                fail("text control character"); return;
            }
        }
        const auto requested = std::make_pair(muse::draw::dataKeyForFont(m_state.font), m_state.font.type());
        auto alias = m_fontAliases.find(requested);
        if (alias == m_fontAliases.end()) {
            alias = m_fontAliases.emplace(requested, m_fonts->actualFont(requested.first, requested.second)).first;
        }
        const auto& key = alias->second;
        FontFace* primary = loadFont(key, m_state.font.type());
        if (!primary) return;
        const auto substitutes = m_fonts->substitutionFonts(m_state.font.type());
        std::set<muse::draw::FontDataKey> selected;
        for (char32_t code : text.toStdU32String()) {
            if (FT_Get_Char_Index(primary->face, code)) continue;
            bool found = false;
            for (auto it = substitutes.rbegin(); it != substitutes.rend(); ++it) {
                FontFace* fallback = loadFont(*it, m_state.font.type());
                if (!fallback) return;
                if (FT_Get_Char_Index(fallback->face, code)) {
                    selected.insert(*it);
                    found = true;
                    break;
                }
            }
            if (!found) { fail("missing font glyph"); return; }
        }
        const double size = m_state.font.pointSizeF() * 1200.0 / 72.0;
        if (!(size > 0) || !std::isfinite(size)) { fail("invalid font size"); return; }
        openElement();
        m_body << "<text x=\"" << point.x() << "\" y=\"" << point.y()
               << "\" font-family=\"" << primary->name;
        for (auto it = substitutes.rbegin(); it != substitutes.rend(); ++it) {
            if (selected.erase(*it)) m_body << "," << m_fontFaces.find(*it)->second.name;
        }
        m_body << "\" font-size=\"" << size
               << "\" font-weight=\"normal\" font-style=\"normal\" text-anchor=\"start\" xml:space=\"preserve\"";
        if (m_state.font.underline() || m_state.font.strike()) {
            m_body << " text-decoration=\"";
            if (m_state.font.underline()) m_body << "underline ";
            if (m_state.font.strike()) m_body << "line-through";
            m_body << "\"";
        }
        m_body << " fill=\"" << color(m_state.pen.color()) << "\" fill-opacity=\""
               << m_state.pen.color().alpha() / 255.0 << "\" stroke=\"none\"";
        transformAttribute();
        m_body << ">" << escape(value) << "</text>";
        closeElement();
    }
    void drawText(const muse::RectF& rect, int flags, const muse::String& text) override {
        using namespace muse::draw;
        const int horizontal = flags & (AlignLeft | AlignRight | AlignHCenter);
        const int vertical = flags & (AlignTop | AlignBottom | AlignVCenter);
        const int allowed = AlignLeft | AlignRight | AlignHCenter | AlignTop | AlignBottom | AlignVCenter
                            | TextSingleLine | TextDontClip;
        if (!(flags & TextDontClip) || (flags & ~allowed)
            || (horizontal && (horizontal & (horizontal - 1)))
            || (vertical && (vertical & (vertical - 1)))) {
            fail("rectangle text alignment"); return;
        }
        FontMetrics metrics(m_state.font);
        const double advance = metrics.horizontalAdvance(text);
        double x = rect.x();
        if (horizontal == AlignRight) x += rect.width() - advance;
        else if (horizontal == AlignHCenter) x += (rect.width() - advance) / 2;
        double y = rect.y() + metrics.ascent();
        if (vertical == AlignBottom) y = rect.y() + rect.height() - metrics.descent();
        else if (vertical == AlignVCenter) y = rect.y() + (rect.height() - metrics.height()) / 2 + metrics.ascent();
        drawText(muse::PointF(x, y), text);
    }
    void drawTextWorkaround(const muse::draw::Font&, const muse::PointF&, const muse::String&) override { fail("text workaround"); }
    void drawSymbol(const muse::PointF& point, char32_t code) override { drawText(point, muse::String::fromUcs4(code)); }
    void drawPixmap(const muse::PointF& point, const muse::draw::Pixmap& pixmap) override {
        if (!m_error.empty()) return;
        const auto data = pixmap.data();
        if (data.empty() || pixmap.width() <= 0 || pixmap.height() <= 0) { fail("invalid pixmap"); return; }
        openElement();
        m_body << "<image x=\"" << point.x() << "\" y=\"" << point.y()
               << "\" width=\"" << pixmap.width() << "\" height=\"" << pixmap.height()
               << "\" preserveAspectRatio=\"none\" href=\"data:image/png;base64,"
               << base64(data.constData(), data.size()) << "\"";
        transformAttribute();
        m_body << "/>";
        closeElement();
    }
    void drawTiledPixmap(const muse::RectF&, const muse::draw::Pixmap&, const muse::PointF&) override { fail("tiled pixmap"); }

    bool hasClipping() const override { return m_state.clipping && !m_state.clip.empty(); }
    void setClipRect(const muse::RectF& rect) override {
        const auto& t = m_state.transform;
        std::ostringstream values;
        values.imbue(std::locale::classic());
        values << std::setprecision(17) << rect.x() << " " << rect.y() << " " << rect.width() << " "
               << rect.height() << " " << t.m11() << " " << t.m12() << " " << t.m21() << " "
               << t.m22() << " " << t.dx() << " " << t.dy();
        const std::string id = "webmscore_clip_" + hexEncode(values.str());
        if (m_clips.insert(id).second) {
            m_defs << "<clipPath id=\"" << id << "\" clipPathUnits=\"userSpaceOnUse\"><rect x=\"" << rect.x()
                   << "\" y=\"" << rect.y() << "\" width=\"" << rect.width() << "\" height=\"" << rect.height() << "\"";
            transformAttribute(m_defs);
            m_defs << "/></clipPath>";
        }
        m_state.clip = id;
        m_state.clipping = true;
    }
    void setMask(const muse::RectF&, const std::vector<muse::RectF>&) override { fail("mask"); }
    void setClipping(bool enabled) override { m_state.clipping = enabled; }

private:
    struct State {
        muse::draw::Font font;
        muse::draw::Pen pen;
        muse::draw::Brush brush { muse::draw::BrushStyle::NoBrush };
        muse::draw::Transform transform;
        std::string clip;
        bool clipping = false;
    };
    struct FontFace {
        muse::ByteArray bytes;
        std::string name;
        FT_Face face = nullptr;
    };
    FontFace* loadFont(const muse::draw::FontDataKey& key, muse::draw::Font::Type type) {
        auto it = m_fontFaces.find(key);
        if (it != m_fontFaces.end()) return &it->second;
        const auto data = m_fonts->fontData(key, type);
        if (!data.valid()) { fail("font unavailable"); return nullptr; }
        FontFace face;
        face.bytes = data.data;
        face.name = fontName(key);
        if (FT_New_Memory_Face(m_library, face.bytes.constData(), face.bytes.size(), 0, &face.face)) {
            fail("font loading"); return nullptr;
        }
        it = m_fontFaces.emplace(key, std::move(face)).first;
        m_fontsCss += "@font-face{font-family:" + it->second.name + ";src:url(data:font/otf;base64,"
                      + base64(it->second.bytes.constData(), it->second.bytes.size()) + ");}";
        return &it->second;
    }
    void fail(const char* operation) { if (m_error.empty()) m_error = std::string("SVG does not support ") + operation; }
    static std::string color(const muse::Color& c) {
        return "rgb(" + std::to_string(c.red()) + "," + std::to_string(c.green()) + "," + std::to_string(c.blue()) + ")";
    }
    static std::string escape(const std::string& input) {
        std::string result;
        for (char c : input) {
            if (c == '&') result += "&amp;";
            else if (c == '<') result += "&lt;";
            else if (c == '>') result += "&gt;";
            else if (c == '"') result += "&quot;";
            else result += c;
        }
        return result;
    }
    static std::string base64(const uint8_t* bytes, size_t size) {
        static const char alphabet[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        std::string out;
        out.reserve((size + 2) / 3 * 4);
        for (size_t i = 0; i < size; i += 3) {
            const uint32_t v = uint32_t(bytes[i]) << 16 | (i + 1 < size ? uint32_t(bytes[i + 1]) << 8 : 0)
                               | (i + 2 < size ? bytes[i + 2] : 0);
            out += alphabet[(v >> 18) & 63]; out += alphabet[(v >> 12) & 63];
            out += i + 1 < size ? alphabet[(v >> 6) & 63] : '=';
            out += i + 2 < size ? alphabet[v & 63] : '=';
        }
        return out;
    }
    static std::string hexEncode(const std::string& value) {
        static const char hex[] = "0123456789abcdef";
        std::string result;
        for (unsigned char ch : value) {
            result += hex[ch >> 4];
            result += hex[ch & 15];
        }
        return result;
    }
    static std::string fontName(const muse::draw::FontDataKey& key) {
        std::string name = "webmscore_478_font_" + hexEncode(key.family().id().toStdString());
        name += key.bold() ? "_b" : "_n";
        name += key.italic() ? "i" : "n";
        return name;
    }
    void transformAttribute(std::ostream& out) const {
        const auto& t = m_state.transform;
        out << " transform=\"matrix(" << t.m11() << " " << t.m12() << " " << t.m21()
            << " " << t.m22() << " " << t.dx() << " " << t.dy() << ")\"";
    }
    void transformAttribute() { transformAttribute(m_body); }
    void openElement() {
        if (hasClipping()) m_body << "<g clip-path=\"url(#" << m_state.clip << ")\">";
    }
    void closeElement() { if (hasClipping()) m_body << "</g>"; }
    void style(bool noFill) {
        using namespace muse::draw;
        const auto& pen = m_state.pen;
        const auto& brush = m_state.brush;
        if (noFill || brush.style() == BrushStyle::NoBrush) m_body << " fill=\"none\"";
        else if (brush.style() == BrushStyle::SolidPattern) {
            m_body << " fill=\"" << color(brush.color()) << "\" fill-opacity=\"" << brush.color().alpha() / 255.0 << "\"";
        } else { fail("brush pattern"); }
        if (pen.style() == PenStyle::NoPen) m_body << " stroke=\"none\"";
        else {
            const double width = pen.widthF();
            if (width <= 0 || !std::isfinite(width)) { fail("cosmetic or invalid pen width"); return; }
            m_body << " stroke=\"" << color(pen.color()) << "\" stroke-opacity=\"" << pen.color().alpha() / 255.0
                   << "\" stroke-width=\"" << width << "\"";
            const char* cap = pen.capStyle() == PenCapStyle::RoundCap ? "round" :
                              pen.capStyle() == PenCapStyle::FlatCap ? "butt" : "square";
            const char* join = pen.joinStyle() == PenJoinStyle::RoundJoin ? "round" :
                               pen.joinStyle() == PenJoinStyle::MiterJoin ? "miter" : "bevel";
            m_body << " stroke-linecap=\"" << cap << "\" stroke-linejoin=\"" << join << "\"";
            const auto pattern = pen.dashPattern();
            if (pen.style() != PenStyle::SolidLine) {
                if (pattern.empty()) { fail("pen dash pattern"); return; }
                m_body << " stroke-dasharray=\"";
                for (double value : pattern) m_body << value * width << " ";
                m_body << "\"";
            }
        }
        transformAttribute();
    }
    const muse::draw::IFontsDatabase* m_fonts;
    State m_state;
    std::vector<State> m_stack;
    std::map<std::pair<muse::draw::FontDataKey, muse::draw::Font::Type>, muse::draw::FontDataKey> m_fontAliases;
    std::map<muse::draw::FontDataKey, FontFace> m_fontFaces;
    std::set<std::string> m_clips;
    std::ostringstream m_body;
    std::ostringstream m_defs;
    std::string m_fontsCss;
    std::string m_error;
    FT_Library m_library = nullptr;
    bool m_active = false;
};
