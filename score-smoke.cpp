#include <algorithm>
#include <cctype>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <iostream>
#include <iterator>
#include <limits>
#include <map>
#include <memory>
#include <set>
#include <vector>

#ifdef SCORE_BROWSER
#include <emscripten/emscripten.h>
#include "musicxml-services.h"
#include "importexport/musicxml/internal/export/exportmusicxml.h"
#include "importexport/musicxml/internal/import/importmusicxmllogger.h"
#include "importexport/musicxml/internal/import/importmusicxmlpass1.h"
#include "importexport/musicxml/internal/import/importmusicxmlpass2.h"
#include "svg-provider.h"
#include "midi-export.h"
#include "draw/painter.h"
#include "engraving/dom/linkedobjects.h"
#include "engraving/dom/tie.h"
#include "engraving/rw/mscsaver.h"
#include "engraving/rw/rwregister.h"
namespace mu::iex::guitarpro {
mu::engraving::Err importGTP(mu::engraving::MasterScore*, muse::io::IODevice*,
                             const muse::modularity::ContextPtr&, bool);
}
#endif

#include "smoke-services.h"
#include "engraving/iengravingfontsprovider.h"
#include "engraving/internal/engravingfont.h"
#include "engraving/infrastructure/smufl.h"
#include "engraving/rendering/score/scorerenderer.h"
#include "engraving/rendering/single/singlerenderer.h"
#include "engraving/rendering/editmode/editmoderenderer.h"
#include "draw/internal/fontprovider.h"
#include "scaled-font-provider.h"
#include "draw/internal/fontsdatabase.h"
#include "draw/internal/fontsengine.h"
#include "engraving/compat/scoreaccess.h"
#include "engraving/dom/masterscore.h"
#include "engraving/dom/drumset.h"
#include "engraving/dom/instrument.h"
#include "engraving/dom/part.h"
#include "engraving/dom/measurebase.h"
#include "engraving/dom/stafftype.h"
#include "engraving/dom/text.h"
#include "engraving/infrastructure/localfileinfoprovider.h"
#include "engraving/rw/mscloader.h"
#include "engraving/style/defaultstyle.h"
#include "global/io/buffer.h"
#include "global/modularity/ioc.h"
#include "global/serialization/json.h"
#include "global/serialization/xmlstreamreader.h"
#include "global/serialization/zipreader.h"
#include "engraving/infrastructure/mscwriter.h"
#include "global/realfn.h"

#ifdef SCORE_BROWSER
#include "score-metadata.h"
#include "score-positions.h"
#include "msc-xml-container.h"
#include "smoke-fonts-database.h"
#include "smoke-image-provider.h"
#endif

#ifdef SCORE_PAINT_PROBE
#include "paint-probe.h"
#include "draw/painter.h"
#endif

class TestFonts final : public mu::engraving::IEngravingFontsProvider {
public:
    void addInternalFont(const std::string& name, const std::string& family, const muse::io::path_t& path) override {
        m_fonts[normalize(name)] = std::make_shared<mu::engraving::EngravingFont>(
            name, family, path, muse::io::dirpath(path) + "/metadata.json", nullptr);
    }
    void addExternalFont(const std::string&, const std::string&, const muse::io::path_t&,
                         const muse::io::path_t&) override {
        std::cerr << "external fonts are not supported by this test\n";
        std::abort();
    }
    mu::engraving::IEngravingFontPtr fontByName(const std::string& name) const override {
        auto it = m_fonts.find(normalize(name));
        if (it == m_fonts.end()) {
            std::cerr << "unavailable engraving font: " << name << "; using Bravura\n";
            it = m_fonts.find("bravura");
        }
        if (it == m_fonts.end()) {
            std::cerr << "missing Bravura fallback font\n";
            std::abort();
        }
        it->second->ensureLoad();
        return it->second;
    }
    std::vector<mu::engraving::IEngravingFontPtr> fonts() const override {
        std::vector<mu::engraving::IEngravingFontPtr> result;
        for (const auto& entry : m_fonts) result.push_back(entry.second);
        return result;
    }
    void setFallbackFont(const std::string& name) override {
        if (normalize(name) != "bravura") {
            std::cerr << "unsupported fallback font: " << name << "\n";
            std::abort();
        }
    }
    mu::engraving::IEngravingFontPtr fallbackFont() const override { return fontByName("Bravura"); }
    bool isFallbackFont(const mu::engraving::IEngravingFont* f) const override { return f == fallbackFont().get(); }
    void clearExternalFonts() override {
        std::cerr << "clearing external fonts is not supported by this test\n";
        std::abort();
    }
    void loadAllFonts() override { for (const auto& entry : m_fonts) entry.second->ensureLoad(); }
private:
    static std::string normalize(std::string name) {
        std::transform(name.begin(), name.end(), name.begin(),
                       [](unsigned char ch) { return static_cast<char>(std::tolower(ch)); });
        return name;
    }
    std::map<std::string, std::shared_ptr<mu::engraving::EngravingFont>> m_fonts;
};

struct ScoreInfo {
    int version = 0;
    size_t staves = 0;
    size_t measures = 0;
    size_t pages = 0;
    std::string tagsJson;
    std::string title;
    std::string musicXml;
    std::string svg;
    std::vector<uint8_t> midi;
};

#ifdef SCORE_BROWSER
static SmokeFontsDatabase* svgFonts = nullptr;
#endif

static muse::String scoreTitle(const mu::engraving::Score* score)
{
    using namespace mu::engraving;
    if (const Text* text = score->getText(TextStyleType::TITLE)) {
        const auto title = text->plainText();
        if (!title.empty()) return title;
    }
    const auto tagged = score->metaTag(u"workTitle");
    if (!tagged.empty()) return tagged;
    const MeasureBase* first = score->first();
    if (first && first->isVBox()) {
        const Text* candidate = nullptr;
        double largest = std::numeric_limits<double>::min();
        double top = std::numeric_limits<double>::max();
        for (const EngravingItem* item : first->el()) {
            if (!item || !item->isText()) continue;
            const Text* text = toText(item);
            const auto style = text->textStyleType();
            if (style != TextStyleType::DEFAULT && style != TextStyleType::FRAME
                && (static_cast<int>(style) < static_cast<int>(TextStyleType::USER1)
                    || static_cast<int>(style) > static_cast<int>(TextStyleType::USER12))) continue;
            if (text->size() < largest || (muse::RealIsEqual(text->size(), largest) && text->y() > top)) continue;
            candidate = text;
            largest = text->size();
            top = text->y();
        }
        if (candidate) {
            const auto title = candidate->plainText();
            if (!title.empty()) return title;
        }
    }
    return score->name();
}

static int describeScore(mu::engraving::MasterScore* score, ScoreInfo& info, std::string& error, bool exportMusicXml,
                         int svgPage = -1, bool exportMidi = false, bool exportMxl = false,
                         bool expandRepeats = true, bool exportRPNs = true, bool exportMetadata = false,
                         int positionMode = 0, bool exportMscz = false, bool generateExcerpts = false,
                         const mu::engraving::MscReader* sourceReader = nullptr, bool doLayout = true)
{
    if (doLayout) score->doLayout();
#ifdef SCORE_BROWSER
    if (generateExcerpts && score->excerpts().empty()) {
        std::vector<mu::engraving::Part*> visibleParts;
        for (auto* part : score->parts()) {
            if (part->show()) visibleParts.push_back(part);
        }
        for (auto* excerpt : mu::engraving::Excerpt::createExcerptsFromParts(visibleParts, score)) {
            score->initExcerpt(excerpt);
            score->addExcerpt(excerpt);
        }
        score->rebuildMidiMapping();
    }
#endif
#ifdef SCORE_PAINT_PROBE
    {
        auto provider = std::make_shared<PaintProbe>();
        muse::draw::Painter painter(provider, "probe");
        mu::engraving::rendering::score::ScoreRenderer renderer;
        mu::engraving::rendering::IScoreRenderer::ScorePaintOptions options;
        options.fromPage = 0;
        options.toPage = 0;
        options.isSetViewport = false;
        options.isPrinting = true;
        renderer.paintScore(&painter, score, options);
        std::cout << "paint";
        for (const auto& entry : provider->counts) std::cout << " " << entry.first << "=" << entry.second;
        std::cout << "\n";
    }
#endif
    info = { score->mscVersion(), score->nstaves(), score->nmeasures(), score->npages() };
    if (!info.staves || !info.measures || (doLayout && !info.pages)) {
        error = "score contains no staves, measures, or pages";
        return 1;
    }
    muse::JsonObject tags;
    for (const auto& entry : score->metaTags()) {
        tags.set(entry.first.toStdString(), entry.second);
    }
    const auto json = muse::JsonDocument(tags).toJson(muse::JsonDocument::Format::Compact);
    info.tagsJson.assign(json.constChar(), json.size());
    info.title = scoreTitle(score).toStdString();
#ifdef SCORE_BROWSER
    if (exportMetadata && !scoreMetadata(score, info.title, info.musicXml, error)) return 1;
    if (positionMode && !scorePositions(score, positionMode == 2, info.musicXml, error)) return 1;
    if (exportMidi && !MidiExport().render(score, info.midi, error, expandRepeats, exportRPNs)) return 1;
    if (svgPage >= 0) {
        if (static_cast<size_t>(svgPage) >= info.pages) {
            error = "SVG page index is out of range";
            return 1;
        }
        mu::engraving::rendering::score::ScoreRenderer renderer;
        mu::engraving::rendering::IScoreRenderer::ScorePaintOptions options;
        options.fromPage = svgPage;
        options.toPage = svgPage;
        options.isSetViewport = false;
        options.isPrinting = true;
        options.printPageBackground = false;
        auto provider = std::make_shared<SvgProvider>(svgFonts);
        const bool wasPdfPrinting = mu::engraving::MScore::pdfPrinting;
        {
            muse::draw::Painter painter(provider, "svg");
            renderer.paintScore(&painter, score, options);
        }
        mu::engraving::MScore::pdfPrinting = wasPdfPrinting;
        if (!provider->error().empty()) {
            error = provider->error();
            return 1;
        }
        const auto size = renderer.pageSizeInch(score, options);
        if (!(size.width() > 0) || !(size.height() > 0)) {
            error = "invalid SVG page size";
            return 1;
        }
        info.svg = provider->svg(size.width() * 1200, size.height() * 1200);
    }
    if (exportMusicXml) {
        muse::io::Buffer output;
        if (!output.open(muse::io::IODevice::WriteOnly)
            || !mu::iex::musicxml::saveXml(score, &output) || output.hasError() || output.data().empty()) {
            error = "failed to export MusicXML";
            return 1;
        }
        info.musicXml.assign(output.data().constChar(), output.data().size());
    }
    if (exportMxl) {
        muse::io::Buffer output;
        if (!output.open(muse::io::IODevice::WriteOnly)
            || !mu::iex::musicxml::saveMxl(score, &output) || output.hasError() || output.data().empty()) {
            error = "failed to export compressed MusicXML";
            return 1;
        }
        info.musicXml.assign(output.data().constChar(), output.data().size());
    }
    if (exportMscz) {
        muse::ByteArray output;
        muse::io::Buffer buffer(&output);
        mu::engraving::MscWriter::Params params;
        params.device = &buffer;
        params.filePath = "score.mscz";
        mu::engraving::MscWriter writer(params);
        if (!writer.open()) {
            error = "failed to create MSCZ container";
            return 1;
        }
        const bool saved = mu::engraving::MscSaver(score->iocContext()).writeMscz(score, writer, false);
        if (sourceReader) {
            const auto thumbnail = sourceReader->readThumbnailFile();
            if (!thumbnail.empty()) writer.writeThumbnailFile(thumbnail);
            const auto audioSettings = sourceReader->readAudioSettingsJsonFile();
            if (!audioSettings.empty()) writer.writeAudioSettingsJsonFile(audioSettings);
            const auto viewSettings = sourceReader->readViewSettingsJsonFile();
            if (!viewSettings.empty()) writer.writeViewSettingsJsonFile(viewSettings);
        }
        writer.close();
        if (!saved || writer.hasError() || output.empty()) {
            error = "failed to export MSCZ";
            return 1;
        }
        info.midi.assign(output.constData(), output.constData() + output.size());
    }
#else
    (void)exportMusicXml;
    (void)svgPage;
    (void)exportMidi;
    (void)exportMxl;
    (void)expandRepeats;
    (void)exportRPNs;
    (void)exportMetadata;
    (void)positionMode;
    (void)exportMscz;
    (void)generateExcerpts;
    (void)sourceReader;
#endif
    return 0;
}

#ifdef SCORE_BROWSER
static bool supportedImages(const mu::engraving::MscReader& reader, bool& hasImages)
{
    std::vector<std::string> imagePaths;
    std::vector<muse::ByteArray> scores { reader.readScoreFile() };
    for (const auto& name : reader.excerptFileNames()) scores.push_back(reader.readExcerptFile(name));
    for (const auto& score : scores) {
        muse::XmlStreamReader xml(score);
        std::vector<bool> paths;
        while (!xml.atEnd()) {
            const auto token = xml.readNext();
            if (token == muse::XmlStreamReader::StartElement && xml.name() == "Image") {
                paths.push_back(false);
                hasImages = true;
            } else if (token == muse::XmlStreamReader::StartElement && xml.name() == "path" && !paths.empty()) {
                if (paths.back()) return false;
                imagePaths.push_back(xml.readText().toStdString());
                paths.back() = true;
            } else if (token == muse::XmlStreamReader::EndElement && xml.name() == "Image") {
                if (paths.empty() || !paths.back()) return false;
                paths.pop_back();
            }
        }
        if (xml.error() != muse::XmlStreamReader::NoError || !paths.empty()) return false;
    }
    if (!hasImages) return true;
    std::set<std::string> pngIds;
    SmokeImageHash hasher;
    static const char hex[] = "0123456789abcdef";
    for (const auto& name : reader.imageFileNames()) {
        const auto data = reader.readImageFile(name);
        muse::Size size;
        if (!smokePngSize(data, size)) continue;
        const auto digest = hasher.hash(data, muse::ICryptographicHash::Algorithm::Md4);
        std::string id;
        for (size_t i = 0; i < digest.size(); ++i) {
            id += hex[digest.constData()[i] >> 4];
            id += hex[digest.constData()[i] & 15];
        }
        pngIds.insert(id);
    }
    for (const auto& path : imagePaths) {
        const auto slash = path.find_last_of("/\\");
        const std::string name = slash == std::string::npos ? path : path.substr(slash + 1);
        const auto dot = name.find_last_of('.');
        const std::string id = dot == std::string::npos ? name : name.substr(0, dot);
        const std::string extension = dot == std::string::npos ? "" : name.substr(dot + 1);
        if (extension == "svg" || extension == "svgz" || !pngIds.count(id)) return false;
    }
    return true;
}
#endif

static int inspectScore(uint8_t* bytes, size_t size, ScoreInfo& info, std::string& error,
                        bool exportMusicXml = false, int svgPage = -1, bool exportMidi = false, bool exportMxl = false,
                        bool expandRepeats = true, bool exportRPNs = true, bool exportMetadata = false,
                        int positionMode = 0, bool generateExcerpts = false, int exportExcerpt = -1,
                        bool doLayout = true)
{
    using namespace mu::engraving;
    if (!bytes || size == 0) {
        error = "score is empty";
        return 2;
    }

    muse::io::Buffer buffer(bytes, size);
    if (!buffer.open(muse::io::IODevice::ReadOnly)) {
        error = "failed to open score buffer";
        return 1;
    }
    MscReader::Params params;
    params.device = &buffer;
    params.filePath = "input.mscz";
    MscReader reader(params);
    auto ret = reader.open();
    if (!ret) {
        error = "failed to open mscz: " + std::to_string(ret.code()) + " " + ret.text();
        return 1;
    }
#ifdef SCORE_BROWSER
    bool hasImages = false;
    const bool imagesSupported = supportedImages(reader, hasImages);
    std::set<std::string> excerptResources;
    if (generateExcerpts) {
        muse::io::Buffer zipBuffer(bytes, size);
        if (!zipBuffer.open(muse::io::IODevice::ReadOnly)) {
            error = "failed to inspect MSCZ resources";
            return 1;
        }
        muse::ZipReader zip(&zipBuffer);
        size_t scoreFiles = 0;
        for (const auto& entry : zip.fileInfoList()) {
            if (entry.isDir) continue;
            const auto path = entry.filePath.toStdString();
            const bool scoreFile = path.find('/') == std::string::npos
                && path.size() > 5 && path.compare(path.size() - 5, 5, ".mscx") == 0;
            if (scoreFile) ++scoreFiles;
            if (!entry.isFile || (!scoreFile && path != "META-INF/container.xml"
                && path != "Thumbnails/thumbnail.png" && path != "score_style.mss"
                && path != "chordlist.xml" && path != "audiosettings.json" && path != "viewsettings.json")) {
                error = "excerpt generation cannot preserve MSCZ resource: " + path;
                return 1;
            }
        }
        if (!zip.exists() || zip.hasError() || scoreFiles != 1) {
            error = "failed to inspect MSCZ resources";
            return 1;
        }
    }
    if (exportExcerpt >= 0) {
        if (!reader.imageFileNames().empty()) {
            error = "excerpt export does not support scores containing images";
            return 1;
        }
        std::set<std::string> allowed { "META-INF/container.xml", "score_style.mss", "chordlist.xml",
                                        "Thumbnails/thumbnail.png", "automation.json",
                                        "audiosettings.json", "viewsettings.json" };
        const auto excerptNames = reader.excerptFileNames();
        for (const auto& name : excerptNames) {
            const std::string base = "Excerpts/" + name.toStdString() + "/";
            allowed.insert(base + name.toStdString() + ".mscx");
            allowed.insert(base + name.toStdString() + ".mss");
            allowed.insert(base + "audiosettings.json");
            allowed.insert(base + "viewsettings.json");
        }
        muse::io::Buffer zipBuffer(bytes, size);
        if (!zipBuffer.open(muse::io::IODevice::ReadOnly)) {
            error = "failed to inspect excerpt resources";
            return 1;
        }
        muse::ZipReader zip(&zipBuffer);
        size_t scoreFileCount = 0;
        for (const auto& entry : zip.fileInfoList()) {
            if (entry.isDir) continue;
            const auto path = entry.filePath.toStdString();
            const bool scoreFile = path.find('/') == std::string::npos
                && path.size() > 5 && path.compare(path.size() - 5, 5, ".mscx") == 0;
            if (scoreFile) ++scoreFileCount;
            if (!entry.isFile || (!scoreFile && !allowed.count(path))) {
                error = "excerpt export cannot preserve MSCZ resource: " + path;
                return 1;
            }
            if (!excerptResources.insert(path).second) {
                error = "excerpt export found a duplicate MSCZ resource: " + path;
                return 1;
            }
        }
        if (!zip.exists() || zip.hasError() || scoreFileCount != 1) {
            error = "failed to inspect excerpt resources";
            return 1;
        }
        const auto automation = reader.readAutomationJsonFile();
        std::string automationText(automation.constChar(), automation.size());
        automationText.erase(std::remove_if(automationText.begin(), automationText.end(),
                                            [](unsigned char ch) { return std::isspace(ch); }),
                             automationText.end());
        if (excerptResources.count("automation.json") && automationText != "[]") {
            error = "excerpt export cannot preserve score automation";
            return 1;
        }
        std::vector<muse::ByteArray> scoreFiles { reader.readScoreFile() };
        for (const auto& name : excerptNames) scoreFiles.push_back(reader.readExcerptFile(name));
        for (const auto& data : scoreFiles) {
            muse::XmlStreamReader xml(data);
            while (!xml.atEnd()) {
                if (xml.readNext() == muse::XmlStreamReader::StartElement && xml.name() == "Image") {
                    error = "excerpt export does not support scores containing images";
                    return 1;
                }
            }
            if (xml.error() != muse::XmlStreamReader::NoError) {
                error = "failed to inspect excerpt resources";
                return 1;
            }
        }
    }
    if (exportMusicXml || exportMxl || svgPage >= 0 || generateExcerpts) {
        muse::XmlStreamReader xml(reader.readScoreFile());
        while (!xml.atEnd()) {
            if (xml.readNext() == muse::XmlStreamReader::StartElement && xml.name() == "Image"
                && (generateExcerpts || exportMusicXml || exportMxl || !imagesSupported)) {
                error = generateExcerpts ? "excerpt generation does not support scores containing images"
                    : (exportMusicXml || exportMxl) ? "MusicXML export does not support scores containing images"
                    : "SVG export does not support scores containing images";
                return 1;
            }
        }
        if (xml.error() != muse::XmlStreamReader::NoError) {
            error = "failed to load score: " + xml.errorString().toStdString();
            return 1;
        }
    }
    const bool oldNoImages = MScore::noImages;
    struct RestoreImages {
        bool value;
        ~RestoreImages() { MScore::noImages = value; }
    } restoreImages { oldNoImages };
    MScore::noImages = !hasImages || !imagesSupported;
#endif
    std::unique_ptr<MasterScore> score(compat::ScoreAccess::createMasterScoreWithBaseStyle(nullptr));
    score->setFileInfoProvider(std::make_shared<LocalFileInfoProvider>("input.mscz"));
    ret = MscLoader().loadMscz(score.get(), reader, nullptr, false);
    if (!ret) {
        error = "failed to load score: " + std::to_string(ret.code()) + " " + ret.text();
        return 1;
    }
    score->rebuildMidiMapping();
#ifdef SCORE_BROWSER
    if (exportExcerpt >= 0) {
        if (static_cast<size_t>(exportExcerpt) >= score->excerpts().size()) {
            error = "excerpt index is out of range";
            return 1;
        }
        auto* excerpt = score->excerpts()[exportExcerpt];
        auto* part = excerpt ? excerpt->excerptScore() : nullptr;
        if (!part) {
            error = "score excerpt is unavailable";
            return 1;
        }
        const auto detachOutsidePart = [part](EngravingObject* item) {
            if (!item || !item->links()) return;
            std::vector<EngravingObject*> outside;
            for (auto* linked : *item->links()) {
                if (linked->score() != part) outside.push_back(linked);
            }
            for (auto* linked : outside) linked->unlink();
        };
        // The temporary master score is discarded after export; keep links within
        // the part, but detach links to items that will not exist in the new file.
        for (auto* staff : part->staves()) detachOutsidePart(staff);
        const auto detachItem = [&](EngravingItem* item) {
            detachOutsidePart(item);
            if (item && item->isNote()) {
                detachOutsidePart(toNote(item)->tieFor());
                detachOutsidePart(toNote(item)->tieBack());
            }
        };
        part->scanElements(detachItem);
        for (const auto& entry : part->spanner()) detachOutsidePart(entry.second);
        for (auto* measure = part->firstMeasure(); measure; measure = measure->nextMeasure()) {
            for (auto* segment = measure->first(); segment; segment = segment->next()) {
                for (size_t track = 0; track < part->ntracks(); ++track) {
                    if (auto* item = segment->element(static_cast<int>(track))) item->scanElements(detachItem);
                }
                for (auto* item : segment->annotations()) item->scanElements(detachItem);
            }
            auto* rest = measure->mmRest();
            if (!rest) continue;
            const auto detachRestItem = [rest](EngravingItem* item) {
                if (!item || !item->links()) return;
                std::vector<EngravingObject*> outside;
                for (auto* linked : *item->links()) {
                    if (!linked->isEngravingItem() || toEngravingItem(linked)->findMeasure() != rest) {
                        outside.push_back(linked);
                    }
                }
                for (auto* linked : outside) linked->unlink();
            };
            rest->scanElements(detachRestItem);
            for (auto* segment = rest->first(); segment; segment = segment->next()) {
                for (size_t track = 0; track < part->ntracks(); ++track) {
                    if (auto* item = segment->element(static_cast<int>(track))) item->scanElements(detachRestItem);
                }
                for (auto* item : segment->annotations()) item->scanElements(detachRestItem);
            }
        }
        muse::io::Buffer styleBuffer;
        if (!styleBuffer.open(muse::io::IODevice::WriteOnly)) {
            error = "failed to create excerpt style";
            return 1;
        }
        part->style().write(&styleBuffer);
        auto tags = score->metaTags();
        for (const auto& entry : part->metaTags()) tags.insert_or_assign(entry.first, entry.second);
        part->setMetaTags(tags);
        muse::io::Buffer scoreBuffer;
        if (!scoreBuffer.open(muse::io::IODevice::ReadWrite)
            || !rw::RWRegister::writer(part->iocContext())->writeScore(part, &scoreBuffer)
            || scoreBuffer.hasError() || scoreBuffer.data().empty() || styleBuffer.hasError()) {
            error = "failed to serialize excerpt";
            return 1;
        }
        std::set<std::string> allIds;
        muse::XmlStreamReader idsXml(scoreBuffer.data());
        while (!idsXml.atEnd()) {
            if (idsXml.readNext() == muse::XmlStreamReader::StartElement && idsXml.name() == "eid") {
                allIds.insert(idsXml.readText().toStdString());
            }
        }
        if (idsXml.error() != muse::XmlStreamReader::NoError) {
            error = "failed to validate serialized excerpt";
            return 1;
        }
        const auto& serialized = scoreBuffer.data();
        std::string scoreXml(reinterpret_cast<const char*>(serialized.constData()), serialized.size());
        std::set<std::string> seenIds;
        std::map<std::string, std::string> externalLinks;
        std::vector<std::string> parentIds;
        size_t linkOffset = 0;
        muse::XmlStreamReader outputXml(serialized);
        while (!outputXml.atEnd()) {
            const auto token = outputXml.readNext();
            if (token == muse::XmlStreamReader::EndElement) {
                if (!parentIds.empty()) parentIds.pop_back();
            } else if (token == muse::XmlStreamReader::StartElement && outputXml.name() == "eid") {
                const auto id = outputXml.readText().toStdString();
                if (!parentIds.empty()) parentIds.back() = id;
                seenIds.insert(id);
            } else if (token == muse::XmlStreamReader::StartElement && outputXml.name() == "linkedTo") {
                const auto id = outputXml.readText().toStdString();
                const std::string tag = "<linkedTo>" + id + "</linkedTo>";
                const auto pos = scoreXml.find(tag, linkOffset);
                if (pos == std::string::npos) {
                    error = "failed to rewrite excerpt link";
                    return 1;
                }
                if (allIds.count(id) && !seenIds.count(id)) {
                    error = "excerpt contains an unsupported external link";
                    return 1;
                }
                if (!allIds.count(id)) {
                    if (parentIds.empty() || parentIds.back().empty()) {
                        error = "excerpt contains a link without an element ID";
                        return 1;
                    }
                    // Rebase a master-only link group onto its first serialized part member.
                    auto [it, inserted] = externalLinks.emplace(id, parentIds.back());
                    const std::string replacement = inserted ? "" : "<linkedTo>" + it->second + "</linkedTo>";
                    scoreXml.replace(pos, tag.size(), replacement);
                    linkOffset = pos + replacement.size();
                } else {
                    linkOffset = pos + tag.size();
                }
            } else if (token == muse::XmlStreamReader::StartElement) {
                parentIds.emplace_back();
            }
        }
        if (outputXml.error() != muse::XmlStreamReader::NoError) {
            error = "failed to validate serialized excerpt";
            return 1;
        }
        muse::ByteArray output;
        muse::io::Buffer buffer(&output);
        MscWriter::Params params;
        params.device = &buffer;
        params.filePath = "excerpt.mscz";
        MscWriter writer(params);
        if (!writer.open()) {
            error = "failed to create excerpt container";
            return 1;
        }
        writer.writeStyleFile(styleBuffer.data());
        const auto chordList = reader.readChordListFile();
        if (excerptResources.count("chordlist.xml") && chordList.empty()) {
            error = "failed to read excerpt chord list";
            return 1;
        }
        if (!chordList.empty()) writer.writeChordListFile(chordList);
        const std::string excerptPrefix = "Excerpts/" + excerpt->fileName().toStdString() + "/";
        const muse::io::path_t excerptPath(excerptPrefix);
        auto audioSettings = excerptResources.count(excerptPrefix + "audiosettings.json")
            ? reader.readAudioSettingsJsonFile(excerptPath)
            : excerptResources.count("audiosettings.json") ? reader.readAudioSettingsJsonFile() : muse::ByteArray();
        if ((excerptResources.count(excerptPrefix + "audiosettings.json") || excerptResources.count("audiosettings.json"))
            && audioSettings.empty()) {
            error = "failed to read excerpt audio settings";
            return 1;
        }
        if (!audioSettings.empty()) writer.writeAudioSettingsJsonFile(audioSettings);
        auto viewSettings = excerptResources.count(excerptPrefix + "viewsettings.json")
            ? reader.readViewSettingsJsonFile(excerptPath)
            : excerptResources.count("viewsettings.json") ? reader.readViewSettingsJsonFile() : muse::ByteArray();
        if ((excerptResources.count(excerptPrefix + "viewsettings.json") || excerptResources.count("viewsettings.json"))
            && viewSettings.empty()) {
            error = "failed to read excerpt view settings";
            return 1;
        }
        if (!viewSettings.empty()) writer.writeViewSettingsJsonFile(viewSettings);
        writer.writeScoreFile(muse::ByteArray(scoreXml.data(), scoreXml.size()));
        writer.close();
        if (writer.hasError() || output.empty()) {
            error = "failed to export excerpt";
            return 1;
        }
        info.midi.assign(output.constData(), output.constData() + output.size());
        return 0;
    }
#else
    (void)exportExcerpt;
#endif
    return describeScore(score.get(), info, error, exportMusicXml, svgPage, exportMidi, exportMxl,
                         expandRepeats, exportRPNs, exportMetadata, positionMode, generateExcerpts,
                         generateExcerpts, generateExcerpts ? &reader : nullptr, doLayout);
}

#ifdef SCORE_BROWSER
static int inspectMusicXml(uint8_t* bytes, size_t size, ScoreInfo& info, std::string& error,
                           bool exportMusicXml = false, int svgPage = -1, bool exportMidi = false, bool exportMxl = false,
                           bool expandRepeats = true, bool exportRPNs = true, bool exportMetadata = false,
                           int positionMode = 0, bool exportMscz = false, bool generateExcerpts = false,
                           bool doLayout = true)
{
    using namespace mu::engraving;
    using namespace mu::iex::musicxml;
    if (!bytes || size == 0) {
        error = "score is empty";
        return 2;
    }
    std::unique_ptr<MasterScore> score(compat::ScoreAccess::createMasterScoreWithBaseStyle(nullptr));
    score->setFileInfoProvider(std::make_shared<LocalFileInfoProvider>("input.musicxml"));
    muse::ByteArray data(bytes, size);
    muse::XmlStreamReader xml(data);
    while (!xml.atEnd()) {
        if (xml.readNext() == muse::XmlStreamReader::StartElement && xml.name() == "image") {
            error = "MusicXML import does not support scores containing images";
            return 1;
        }
    }
    if (xml.error() != muse::XmlStreamReader::NoError) {
        error = "failed to import MusicXML: " + xml.errorString().toStdString();
        return 1;
    }
    {
        ScoreLoad loading;
        MusicXmlLogger logger;
        logger.setLoggingLevel(MusicXmlLogger::Level::MXML_ERROR);
        MusicXmlParserPass1 pass1(score.get(), &logger);
        const Err first = pass1.parse(data);
        if (first != Err::NoError || !pass1.errors().isEmpty()) {
            error = "failed to import MusicXML (" + std::to_string(static_cast<int>(first))
                    + "): " + pass1.errors().toStdString();
            return 1;
        }
        MusicXmlParserPass2 pass2(score.get(), pass1, &logger);
        const Err second = pass2.parse(data);
        if (second != Err::NoError || !pass2.errors().isEmpty()) {
            error = "failed to import MusicXML (" + std::to_string(static_cast<int>(second))
                    + "): " + pass2.errors().toStdString();
            return 1;
        }
        for (const Part* part : score->parts()) {
            for (const auto& entry : part->instruments()) entry.second->updateInstrumentId();
        }
    }
    score->connectTies();
    score->rebuildMidiMapping();
    const int result = describeScore(score.get(), info, error, exportMusicXml, svgPage, exportMidi, exportMxl,
                                     expandRepeats, exportRPNs, exportMetadata, positionMode, exportMscz,
                                     generateExcerpts, nullptr, doLayout);
    info.version = -1;
    return result;
}
#endif

static int initializeEngine(const std::string& root)
{
    using namespace mu::engraving;
    for (const char* resource : { ":/fonts/fonts_tablature.xml", ":/fonts/fonts_figuredbass.xml",
                                  ":/engraving/styles/chords_std.xml", ":/fonts/edwin/Edwin-Roman.otf",
                                  ":/fonts/leland/Leland.otf", ":/fonts/leland/metadata.json",
                                  ":/fonts/bravura/Bravura.otf", ":/fonts/bravura/metadata.json" }) {
        std::ifstream file(smokeResourcePath(root, muse::io::path_t(resource)), std::ios::binary);
        if (!file) {
            std::cerr << "missing required resource: " << resource << "\n";
            return 2;
        }
    }

    auto ioc = muse::modularity::globalIoc();
#ifdef SCORE_BROWSER
    ioc->registerExport<muse::IApplication>("smoke", new MusicXmlApplication());
    ioc->registerExport<mu::iex::musicxml::IMusicXmlConfiguration>("smoke", new MusicXmlConfiguration());
    ioc->registerExport<muse::ICryptographicHash>("smoke", new SmokeImageHash());
    ioc->registerExport<muse::draw::IImageProvider>("smoke", new SmokeImageProvider());
#endif
    ioc->registerExport<muse::io::IFileSystem>("smoke", new SmokeFileSystem(root));
    ioc->registerExport<IEngravingConfiguration>("smoke", new SmokeConfiguration());
    ioc->registerExport<rendering::IScoreRenderer>("smoke", new rendering::score::ScoreRenderer());
    ioc->registerExport<rendering::ISingleRenderer>("smoke", new rendering::single::SingleRenderer());
    ioc->registerExport<rendering::IEditModeRenderer>("smoke", new rendering::editmode::EditModeRenderer());
#ifdef SCORE_BROWSER
    auto* db = new SmokeFontsDatabase();
    svgFonts = db;
#else
    auto* db = new muse::draw::FontsDatabase();
#endif
    ioc->registerExport<muse::draw::IFontsDatabase>("smoke", db);
    ioc->registerExport<muse::draw::IFontsEngine>("smoke", new muse::draw::FontsEngine(nullptr));
    ioc->registerExport<muse::draw::IFontProvider>("smoke", new ScaledFontProvider());
    auto* fonts = new TestFonts();
    ioc->registerExport<IEngravingFontsProvider>("smoke", fonts);
    using muse::draw::Font;
    using muse::draw::FontDataKey;
    db->addFont(FontDataKey(u"Edwin"), ":/fonts/edwin/Edwin-Roman.otf");
    db->addFont(FontDataKey(u"Edwin", true, false), ":/fonts/edwin/Edwin-Bold.otf");
    db->addFont(FontDataKey(u"Edwin", false, true), ":/fonts/edwin/Edwin-Italic.otf");
    db->addFont(FontDataKey(u"Edwin", true, true), ":/fonts/edwin/Edwin-BdIta.otf");
    auto addMusicFont = [db, fonts](const std::string& name, const FontDataKey& key,
                                    const muse::io::path_t& path) {
        db->addFont(key, path);
        fonts->addInternalFont(name, key.family().id().toStdString(), path);
    };
    addMusicFont("Bravura", FontDataKey(u"Bravura"), ":/fonts/bravura/Bravura.otf");
    addMusicFont("Leland", FontDataKey(u"Leland"), ":/fonts/leland/Leland.otf");
    addMusicFont("Emmentaler", FontDataKey(u"MScore"), ":/fonts/mscore/MScore.otf");
    addMusicFont("Gonville", FontDataKey(u"Gootville"), ":/fonts/gootville/Gootville.otf");
    addMusicFont("MuseJazz", FontDataKey(u"MuseJazz"), ":/fonts/musejazz/MuseJazz.otf");
    addMusicFont("Petaluma", FontDataKey(u"Petaluma"), ":/fonts/petaluma/Petaluma.otf");
    addMusicFont("Finale Maestro", FontDataKey(u"Finale Maestro"), ":/fonts/finalemaestro/FinaleMaestro.otf");
    addMusicFont("Finale Broadway", FontDataKey(u"Finale Broadway"), ":/fonts/finalebroadway/FinaleBroadway.otf");
    db->addFont(FontDataKey(u"Bravura Text"), ":/fonts/bravura/BravuraText.otf");
    db->addFont(FontDataKey(u"Leland Text"), ":/fonts/leland/LelandText.otf");
    db->addFont(FontDataKey(u"MScore Text"), ":/fonts/mscore/MScoreText.otf");
    db->addFont(FontDataKey(u"Gootville Text"), ":/fonts/gootville/GootvilleText.otf");
    db->addFont(FontDataKey(u"MuseJazz Text"), ":/fonts/musejazz/MuseJazzText.otf");
    db->addFont(FontDataKey(u"Petaluma Text"), ":/fonts/petaluma/PetalumaText.otf");
    db->addFont(FontDataKey(u"Finale Maestro Text"), ":/fonts/finalemaestro/FinaleMaestroText.otf");
    db->addFont(FontDataKey(u"Finale Broadway Text"), ":/fonts/finalebroadway/FinaleBroadwayText.otf");
    db->addFont(FontDataKey(u"FreeSerif"), ":/fonts/FreeSerif.ttf");
    db->addFont(FontDataKey(u"FreeSerif", true, false), ":/fonts/FreeSerifBold.ttf");
    db->addFont(FontDataKey(u"FreeSerif", false, true), ":/fonts/FreeSerifItalic.ttf");
    db->addFont(FontDataKey(u"FreeSerif", true, true), ":/fonts/FreeSerifBoldItalic.ttf");
    db->addFont(FontDataKey(u"FreeSans"), ":/fonts/FreeSans.ttf");
    db->addFont(FontDataKey(u"MScoreTabulature"), ":/fonts/mscoreTab.ttf");
    db->addFont(FontDataKey(u"MscoreBC"), ":/fonts/mscore-BC.ttf");
    db->addFont(FontDataKey(u"Campania"), ":/fonts/campania/Campania.otf");
    db->setDefaultFont(Font::Type::Unknown, FontDataKey(u"Edwin"));
    db->setDefaultFont(Font::Type::Text, FontDataKey(u"Edwin"));
    db->setDefaultFont(Font::Type::MusicSymbol, FontDataKey(u"Bravura"));
    db->setDefaultFont(Font::Type::MusicSymbolText, FontDataKey(u"Bravura Text"));
    db->setDefaultFont(Font::Type::Tablature, FontDataKey(u"FreeSerif"));

    MScore::noGui = true;
    MScore::noImages = true;
    if (!Smufl::init()) {
        std::cerr << "SMuFL initialization failed\n";
        return 1;
    }
    DefaultStyle::instance()->init({}, {}, SizeF(8.27, 11.69));
    StaffType::initStaffTypes(muse::draw::Color::BLACK);
    Drumset::initDrumset();
    return 0;
}

#ifdef SCORE_BROWSER
static ScoreInfo browserInfo;
static std::string browserError;
static bool browserInitialized = false;
static bool browserInitAttempted = false;

extern "C" {
EMSCRIPTEN_KEEPALIVE int score_init()
{
    if (browserInitAttempted) return browserInitialized ? 0 : 1;
    browserInitAttempted = true;
    const int result = initializeEngine("/resources");
    browserInitialized = result == 0;
    if (!browserInitialized) browserError = "score engine initialization failed; see console for details";
    return result;
}
EMSCRIPTEN_KEEPALIVE void score_set_log_level(int level)
{
    muse::logger::Logger::instance()->setLevel(static_cast<muse::logger::Level>(level));
}
EMSCRIPTEN_KEEPALIVE int score_add_font(uint8_t* data, unsigned int size)
{
    browserError.clear();
    if (!browserInitialized) {
        browserError = "score engine is not initialized";
        return 1;
    }
    if (!data || !size) {
        browserError = "font is empty";
        return 1;
    }
    return svgFonts->addCustomFont(data, size, browserError) ? 0 : 1;
}
EMSCRIPTEN_KEEPALIVE int score_inspect(uint8_t* data, unsigned int size, int doLayout)
{
    browserInfo = {};
    browserError.clear();
    if (!browserInitialized) {
        browserError = "score engine is not initialized";
        return 1;
    }
    return inspectScore(data, size, browserInfo, browserError, false, -1, false, false,
                        true, true, false, 0, false, -1, doLayout);
}
EMSCRIPTEN_KEEPALIVE int score_pack_mscx(uint8_t* data, unsigned int size)
{
    browserInfo = {};
    browserError.clear();
    if (!browserInitialized) {
        browserError = "score engine is not initialized";
        return 1;
    }
    if (!data || !size) {
        browserError = "score is empty";
        return 1;
    }
    muse::ByteArray output;
    bool isBundle = false;
    if (!mscXmlBundleToZip(muse::ByteArray(data, size), output, isBundle, browserError)) return 1;
    if (isBundle) {
        browserInfo.midi.assign(output.constData(), output.constData() + output.size());
        return 0;
    }
    muse::io::Buffer buffer(&output);
    mu::engraving::MscWriter::Params params;
    params.device = &buffer;
    params.filePath = "input.mscz";
    mu::engraving::MscWriter writer(params);
    if (!writer.open()) {
        browserError = "failed to create MSCZ container";
        return 1;
    }
    writer.writeScoreFile(muse::ByteArray(data, size));
    writer.close();
    if (writer.hasError() || output.empty()) {
        browserError = "failed to write MSCZ container";
        return 1;
    }
    browserInfo.midi.assign(output.constData(), output.constData() + output.size());
    return 0;
}
EMSCRIPTEN_KEEPALIVE int score_export_mscx(uint8_t* data, unsigned int size)
{
    browserInfo = {};
    browserError.clear();
    if (!browserInitialized) {
        browserError = "score engine is not initialized";
        return 1;
    }
    if (!data || !size) {
        browserError = "score is empty";
        return 1;
    }
    return mscZipToXmlBundle(data, size, browserInfo.midi, browserError) ? 0 : 1;
}
EMSCRIPTEN_KEEPALIVE int score_inspect_musicxml(uint8_t* data, unsigned int size, int doLayout)
{
    browserInfo = {};
    browserError.clear();
    if (!browserInitialized) {
        browserError = "score engine is not initialized";
        return 1;
    }
    return inspectMusicXml(data, size, browserInfo, browserError, false, -1, false, false,
                           true, true, false, 0, false, false, doLayout);
}
EMSCRIPTEN_KEEPALIVE int score_import_guitarpro(uint8_t* data, unsigned int size, int doLayout)
{
    using namespace mu::engraving;
    browserInfo = {};
    browserError.clear();
    if (!browserInitialized) {
        browserError = "score engine is not initialized";
        return 1;
    }
    if (!data || size < 32) {
        browserError = "invalid or truncated Guitar Pro file";
        return 1;
    }
    const bool zipFile = std::memcmp(data, "PK\x03\x04", 4) == 0;
    const bool compressed = std::memcmp(data, "BCFZ", 4) == 0;
    const bool legacy = std::memcmp(data + 1, "FIC", 3) == 0;
    const bool powerTab = std::memcmp(data, "ptab", 4) == 0;
    if (!zipFile && !compressed && !legacy && !powerTab) {
        browserError = "unsupported Guitar Pro format";
        return 1;
    }
    if (legacy && data[0] > 29) {
        browserError = "invalid Guitar Pro header length";
        return 1;
    }
    if (zipFile) {
        muse::io::Buffer zipBuffer(data, size);
        if (!zipBuffer.open(muse::io::IODevice::ReadOnly)) {
            browserError = "failed to inspect Guitar Pro archive";
            return 1;
        }
        muse::ZipReader zip(&zipBuffer);
        const auto gpif = zip.fileData("Content/score.gpif");
        if (!zip.exists() || zip.hasError() || gpif.empty()) {
            browserError = "invalid Guitar Pro archive";
            return 1;
        }
        muse::XmlStreamReader xml(gpif);
        while (!xml.atEnd()) xml.readNext();
        if (xml.error() != muse::XmlStreamReader::NoError) {
            browserError = "invalid Guitar Pro score XML";
            return 1;
        }
    }
    auto score = std::unique_ptr<MasterScore>(compat::ScoreAccess::createMasterScoreWithBaseStyle(nullptr));
    score->setFileInfoProvider(std::make_shared<LocalFileInfoProvider>("input.gp"));
    muse::io::Buffer buffer(data, size);
    {
        ScoreLoad loading;
        const Err result = mu::iex::guitarpro::importGTP(score.get(), &buffer, muse::modularity::globalCtx(), false);
        if (result != Err::NoError || !score->nstaves() || !score->nmeasures()) {
            browserError = "failed to import Guitar Pro score (" + std::to_string(static_cast<int>(result)) + ")";
            return 1;
        }
    }
    score->connectTies();
    score->rebuildMidiMapping();
    return describeScore(score.get(), browserInfo, browserError, false, -1, false, false,
                         true, true, false, 0, true, false, nullptr, doLayout);
}
EMSCRIPTEN_KEEPALIVE int score_export_metadata(uint8_t* data, unsigned int size, int doLayout)
{
    browserInfo = {};
    browserError.clear();
    if (!browserInitialized) {
        browserError = "score engine is not initialized";
        return 1;
    }
    return inspectScore(data, size, browserInfo, browserError, false, -1, false, false, true, true, true,
                        0, false, -1, doLayout);
}
EMSCRIPTEN_KEEPALIVE int score_export_musicxml_metadata(uint8_t* data, unsigned int size, int doLayout)
{
    browserInfo = {};
    browserError.clear();
    if (!browserInitialized) {
        browserError = "score engine is not initialized";
        return 1;
    }
    return inspectMusicXml(data, size, browserInfo, browserError, false, -1, false, false, true, true, true,
                           0, false, false, doLayout);
}
EMSCRIPTEN_KEEPALIVE int score_export_positions(uint8_t* data, unsigned int size, int segments)
{
    browserInfo = {};
    browserError.clear();
    if (!browserInitialized) {
        browserError = "score engine is not initialized";
        return 1;
    }
    return inspectScore(data, size, browserInfo, browserError, false, -1, false, false, true, true, false,
                        segments ? 2 : 1);
}
EMSCRIPTEN_KEEPALIVE int score_export_musicxml_positions(uint8_t* data, unsigned int size, int segments)
{
    browserInfo = {};
    browserError.clear();
    if (!browserInitialized) {
        browserError = "score engine is not initialized";
        return 1;
    }
    return inspectMusicXml(data, size, browserInfo, browserError, false, -1, false, false, true, true, false,
                           segments ? 2 : 1);
}
EMSCRIPTEN_KEEPALIVE int score_export_musicxml(uint8_t* data, unsigned int size)
{
    browserInfo = {};
    browserError.clear();
    if (!browserInitialized) {
        browserError = "score engine is not initialized";
        return 1;
    }
    return inspectScore(data, size, browserInfo, browserError, true);
}
EMSCRIPTEN_KEEPALIVE int score_render_svg(uint8_t* data, unsigned int size, int page)
{
    browserInfo = {};
    browserError.clear();
    if (!browserInitialized) {
        browserError = "score engine is not initialized";
        return 1;
    }
    if (page < 0) {
        browserError = "SVG page index is out of range";
        return 1;
    }
    return inspectScore(data, size, browserInfo, browserError, false, page);
}
EMSCRIPTEN_KEEPALIVE int score_export_midi(uint8_t* data, unsigned int size, int expandRepeats, int exportRPNs, int doLayout)
{
    browserInfo = {};
    browserError.clear();
    if (!browserInitialized) {
        browserError = "score engine is not initialized";
        return 1;
    }
    return inspectScore(data, size, browserInfo, browserError, false, -1, true, false, expandRepeats, exportRPNs,
                        false, 0, false, -1, doLayout);
}
EMSCRIPTEN_KEEPALIVE int score_reexport_musicxml(uint8_t* data, unsigned int size)
{
    browserInfo = {};
    browserError.clear();
    if (!browserInitialized) {
        browserError = "score engine is not initialized";
        return 1;
    }
    return inspectMusicXml(data, size, browserInfo, browserError, true);
}
EMSCRIPTEN_KEEPALIVE int score_render_musicxml_svg(uint8_t* data, unsigned int size, int page)
{
    browserInfo = {};
    browserError.clear();
    if (!browserInitialized) {
        browserError = "score engine is not initialized";
        return 1;
    }
    if (page < 0) {
        browserError = "SVG page index is out of range";
        return 1;
    }
    return inspectMusicXml(data, size, browserInfo, browserError, false, page);
}
EMSCRIPTEN_KEEPALIVE int score_export_musicxml_midi(uint8_t* data, unsigned int size, int expandRepeats, int exportRPNs, int doLayout)
{
    browserInfo = {};
    browserError.clear();
    if (!browserInitialized) {
        browserError = "score engine is not initialized";
        return 1;
    }
    return inspectMusicXml(data, size, browserInfo, browserError, false, -1, true, false, expandRepeats, exportRPNs,
                           false, 0, false, false, doLayout);
}
EMSCRIPTEN_KEEPALIVE int score_export_mxl(uint8_t* data, unsigned int size)
{
    browserInfo = {};
    browserError.clear();
    if (!browserInitialized) {
        browserError = "score engine is not initialized";
        return 1;
    }
    return inspectScore(data, size, browserInfo, browserError, false, -1, false, true);
}
EMSCRIPTEN_KEEPALIVE int score_export_musicxml_mxl(uint8_t* data, unsigned int size)
{
    browserInfo = {};
    browserError.clear();
    if (!browserInitialized) {
        browserError = "score engine is not initialized";
        return 1;
    }
    return inspectMusicXml(data, size, browserInfo, browserError, false, -1, false, true);
}
EMSCRIPTEN_KEEPALIVE int score_export_musicxml_mscz(uint8_t* data, unsigned int size)
{
    browserInfo = {};
    browserError.clear();
    if (!browserInitialized) {
        browserError = "score engine is not initialized";
        return 1;
    }
    return inspectMusicXml(data, size, browserInfo, browserError, false, -1, false, false, true, true, false, 0, true);
}
EMSCRIPTEN_KEEPALIVE int score_generate_excerpts(uint8_t* data, unsigned int size)
{
    browserInfo = {};
    browserError.clear();
    if (!browserInitialized) {
        browserError = "score engine is not initialized";
        return 1;
    }
    return inspectScore(data, size, browserInfo, browserError, false, -1, false, false, true, true, false, 0, true);
}
EMSCRIPTEN_KEEPALIVE int score_generate_musicxml_excerpts(uint8_t* data, unsigned int size)
{
    browserInfo = {};
    browserError.clear();
    if (!browserInitialized) {
        browserError = "score engine is not initialized";
        return 1;
    }
    return inspectMusicXml(data, size, browserInfo, browserError, false, -1, false, false, true, true, false, 0,
                           true, true);
}
EMSCRIPTEN_KEEPALIVE int score_export_excerpt(uint8_t* data, unsigned int size, int excerptId)
{
    browserInfo = {};
    browserError.clear();
    if (!browserInitialized) {
        browserError = "score engine is not initialized";
        return 1;
    }
    if (excerptId < 0) {
        browserError = "excerpt index is out of range";
        return 1;
    }
    return inspectScore(data, size, browserInfo, browserError, false, -1, false, false, true, true, false, 0,
                        false, excerptId);
}
EMSCRIPTEN_KEEPALIVE int score_extract_mxl(uint8_t* data, unsigned int size)
{
    browserInfo = {};
    browserError.clear();
    if (!browserInitialized) {
        browserError = "score engine is not initialized";
        return 1;
    }
    if (!data || !size) {
        browserError = "score is empty";
        return 1;
    }
    muse::io::Buffer input(data, size);
    if (!input.open(muse::io::IODevice::ReadOnly)) {
        browserError = "failed to open compressed MusicXML";
        return 1;
    }
    muse::ZipReader zip(&input);
    if (!zip.exists() || zip.hasError() || !zip.fileExists("META-INF/container.xml")) {
        browserError = "invalid compressed MusicXML container";
        return 1;
    }
    muse::XmlStreamReader manifest(zip.fileData("META-INF/container.xml"));
    muse::String rootfile;
    while (!manifest.atEnd()) {
        if (manifest.readNext() == muse::XmlStreamReader::StartElement && manifest.name() == "rootfile"
            && rootfile.empty()) {
            rootfile = manifest.attribute("full-path");
        }
    }
    if (manifest.error() != muse::XmlStreamReader::NoError || rootfile.empty()
        || !zip.fileExists(rootfile.toStdString())) {
        browserError = "invalid compressed MusicXML rootfile";
        return 1;
    }
    const muse::ByteArray contents = zip.fileData(rootfile.toStdString());
    if (zip.hasError() || contents.empty()) {
        browserError = "failed to read compressed MusicXML rootfile";
        return 1;
    }
    browserInfo.musicXml.assign(contents.constChar(), contents.size());
    return 0;
}
EMSCRIPTEN_KEEPALIVE const char* score_error() { return browserError.c_str(); }
EMSCRIPTEN_KEEPALIVE int score_version() { return browserInfo.version; }
EMSCRIPTEN_KEEPALIVE size_t score_staves() { return browserInfo.staves; }
EMSCRIPTEN_KEEPALIVE size_t score_measures() { return browserInfo.measures; }
EMSCRIPTEN_KEEPALIVE size_t score_pages() { return browserInfo.pages; }
EMSCRIPTEN_KEEPALIVE const char* score_tags() { return browserInfo.tagsJson.c_str(); }
EMSCRIPTEN_KEEPALIVE const char* score_title() { return browserInfo.title.c_str(); }
EMSCRIPTEN_KEEPALIVE const char* score_musicxml() { return browserInfo.musicXml.c_str(); }
EMSCRIPTEN_KEEPALIVE size_t score_musicxml_size() { return browserInfo.musicXml.size(); }
EMSCRIPTEN_KEEPALIVE const char* score_svg() { return browserInfo.svg.c_str(); }
EMSCRIPTEN_KEEPALIVE size_t score_svg_size() { return browserInfo.svg.size(); }
EMSCRIPTEN_KEEPALIVE const uint8_t* score_midi() { return browserInfo.midi.data(); }
EMSCRIPTEN_KEEPALIVE size_t score_midi_size() { return browserInfo.midi.size(); }
}
#else
int main(int argc, char** argv)
{
    if (argc < 3) {
        std::cerr << "usage: score-smoke score.mscz musescore-source-directory [additional-scores...]\n";
        return 2;
    }
    const int initialized = initializeEngine(argv[2]);
    if (initialized != 0) return initialized;
    for (int i = 1; i < argc; ++i) {
        if (i == 2) continue;
        std::ifstream input(argv[i], std::ios::binary);
        if (!input) {
            std::cerr << "failed to open score\n";
            return 2;
        }
        std::vector<uint8_t> bytes((std::istreambuf_iterator<char>(input)), {});
        if (input.bad()) {
            std::cerr << "failed to read score\n";
            return 2;
        }
        ScoreInfo info;
        std::string error;
        const int result = inspectScore(bytes.data(), bytes.size(), info, error);
        if (result != 0) std::cerr << error << "\n";
        if (result != 0) return result;
        std::cout << "score version=" << info.version << " staves=" << info.staves
                  << " measures=" << info.measures << " pages=" << info.pages << "\n";
    }
    return 0;
}
#endif
