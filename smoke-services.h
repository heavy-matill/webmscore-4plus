#pragma once

#include <cstdlib>
#include <fstream>
#include <iostream>
#include <iterator>
#include <string>
#include <utility>
#include <vector>

#include "engraving/iengravingconfiguration.h"
#include "global/io/ifilesystem.h"

[[noreturn]] inline void unsupportedSmokeOperation(const char* operation)
{
    std::cerr << "unsupported smoke-test operation: " << operation << "\n";
    std::abort();
}

class SmokeConfiguration final : public mu::engraving::IEngravingConfiguration {
public:
    muse::io::path_t appDataPath() const override { unsupportedSmokeOperation(__func__); }
    muse::io::path_t defaultStyleFilePath() const override { unsupportedSmokeOperation(__func__); }
    void setDefaultStyleFilePath(const muse::io::path_t&) override { unsupportedSmokeOperation(__func__); }
    muse::async::Channel<muse::io::path_t> defaultStyleFilePathChanged() const override { unsupportedSmokeOperation(__func__); }
    muse::io::path_t partStyleFilePath() const override { unsupportedSmokeOperation(__func__); }
    void setPartStyleFilePath(const muse::io::path_t&) override { unsupportedSmokeOperation(__func__); }
    muse::async::Channel<muse::io::path_t> partStyleFilePathChanged() const override { unsupportedSmokeOperation(__func__); }
    mu::engraving::SizeF defaultPageSize() const override { unsupportedSmokeOperation(__func__); }
    bool canLayoutIcons() const override { return false; }
    muse::String iconsFontFamily() const override { unsupportedSmokeOperation(__func__); }
    mu::engraving::Color defaultColor() const override { return mu::engraving::Color::BLACK; }
    mu::engraving::Color scoreInversionColor() const override { unsupportedSmokeOperation(__func__); }
    mu::engraving::Color lassoColor() const override { unsupportedSmokeOperation(__func__); }
    mu::engraving::Color warningColor() const override { unsupportedSmokeOperation(__func__); }
    mu::engraving::Color warningSelectedColor() const override { unsupportedSmokeOperation(__func__); }
    mu::engraving::Color criticalColor() const override { unsupportedSmokeOperation(__func__); }
    mu::engraving::Color criticalBackgroundColor() const override { unsupportedSmokeOperation(__func__); }
    mu::engraving::Color criticalSelectedColor() const override { unsupportedSmokeOperation(__func__); }
    mu::engraving::Color thumbnailBackgroundColor() const override { unsupportedSmokeOperation(__func__); }
    mu::engraving::Color noteBackgroundColor() const override { unsupportedSmokeOperation(__func__); }
    mu::engraving::Color fontPrimaryColor() const override { unsupportedSmokeOperation(__func__); }
    mu::engraving::Color voiceColor(mu::engraving::voice_idx_t) const override { unsupportedSmokeOperation(__func__); }
    double guiScaling() const override { unsupportedSmokeOperation(__func__); }
    mu::engraving::Color selectionColor(mu::engraving::voice_idx_t, bool, bool) const override { unsupportedSmokeOperation(__func__); }
    void setSelectionColor(mu::engraving::voice_idx_t, mu::engraving::Color) override { unsupportedSmokeOperation(__func__); }
    muse::async::Channel<mu::engraving::voice_idx_t, mu::engraving::Color> selectionColorChanged() const override {
        unsupportedSmokeOperation(__func__);
    }
    bool dynamicsApplyToAllVoices() const override { unsupportedSmokeOperation(__func__); }
    void setDynamicsApplyToAllVoices(bool) override { unsupportedSmokeOperation(__func__); }
    muse::async::Channel<bool> dynamicsApplyToAllVoicesChanged() const override { unsupportedSmokeOperation(__func__); }
    bool autoUpdateFretboardDiagrams() const override { unsupportedSmokeOperation(__func__); }
    void setAutoUpdateFretboardDiagrams(bool) override { unsupportedSmokeOperation(__func__); }
    muse::async::Channel<bool> autoUpdateFretboardDiagramsChanged() const override { unsupportedSmokeOperation(__func__); }
    mu::engraving::Color formattingColor() const override { unsupportedSmokeOperation(__func__); }
    muse::async::Channel<mu::engraving::Color> formattingColorChanged() const override { unsupportedSmokeOperation(__func__); }
    mu::engraving::Color invisibleColor() const override { unsupportedSmokeOperation(__func__); }
    muse::async::Channel<mu::engraving::Color> invisibleColorChanged() const override { unsupportedSmokeOperation(__func__); }
    mu::engraving::Color unlinkedColor() const override { unsupportedSmokeOperation(__func__); }
    muse::async::Channel<mu::engraving::Color> unlinkedColorChanged() const override { unsupportedSmokeOperation(__func__); }
    mu::engraving::Color frameColor() const override { unsupportedSmokeOperation(__func__); }
    muse::async::Channel<mu::engraving::Color> frameColorChanged() const override { unsupportedSmokeOperation(__func__); }
    mu::engraving::Color scoreGreyColor() const override { unsupportedSmokeOperation(__func__); }
    mu::engraving::Color highlightSelectionColor(mu::engraving::voice_idx_t) const override { unsupportedSmokeOperation(__func__); }
    const DebuggingOptions& debuggingOptions() const override { unsupportedSmokeOperation(__func__); }
    void setDebuggingOptions(const DebuggingOptions&) override { unsupportedSmokeOperation(__func__); }
    muse::async::Notification debuggingOptionsChanged() const override { unsupportedSmokeOperation(__func__); }
    bool isAccessibleEnabled() const override { unsupportedSmokeOperation(__func__); }
    bool doNotSaveEIDsForBackCompat() const override { return false; }
    void setDoNotSaveEIDsForBackCompat(bool) override { unsupportedSmokeOperation(__func__); }
    bool allowReadingImagesFromOutsideMscz() const override { return false; }
    bool guitarProImportExperimental() const override { return false; }
    bool negativeFretsAllowed() const override { return guitarProImportExperimental(); }
    void setGuitarProMultivoiceEnabled(bool enabled) override { m_guitarProMultivoiceEnabled = enabled; }
    bool guitarProMultivoiceEnabled() const override { return m_guitarProMultivoiceEnabled; }
    bool minDistanceForPartialSkylineCalculated() const override { return guitarProImportExperimental(); }
    bool specificSlursLayoutWorkaround() const override { return guitarProImportExperimental(); }
    bool preferSameStringForTranspose() const override { return false; }
    void setPreferSameStringForTranspose(bool) override { unsupportedSmokeOperation(__func__); }
    int maxScaledImageDim() const override { return 1; }
    void setMaxScaledImageDim(int) override { unsupportedSmokeOperation(__func__); }
private:
    bool m_guitarProMultivoiceEnabled = false;
};

inline std::string smokeResourcePath(const std::string& root, const muse::io::path_t& path)
{
    const std::string name = path.toStdString();
    if (name.find("..") != std::string::npos || name.find('\\') != std::string::npos) return {};
#ifdef SCORE_BROWSER
    const std::string sep = "/";
#else
    const std::string sep = "\\";
#endif
    if (name == ":/fonts/fonts_tablature.xml") return root + sep + "fonts" + sep + "fonts_tablature.xml";
    if (name == ":/fonts/fonts_figuredbass.xml") return root + sep + "fonts" + sep + "fonts_figuredbass.xml";
    if (name == ":/fonts/leland/metadata.json") return root + sep + "fonts" + sep + "leland" + sep + "leland_metadata.json";
    if (name == ":/fonts/bravura/metadata.json") return root + sep + "fonts" + sep + "bravura" + sep + "bravura_metadata.json";
    if (name.rfind(":/fonts/", 0) == 0) return root + sep + name.substr(2);
    if (name.rfind(":/engraving/styles/", 0) == 0) {
        const auto file = name.substr(19);
        return root + sep + "src" + sep + "engraving" + sep + "data" + sep
               + (file.find("chords") != std::string::npos ? "chords" : "styles") + sep + file;
    }
    return {};
}

class SmokeFileSystem final : public muse::io::IFileSystem {
public:
    explicit SmokeFileSystem(std::string root) : m_root(std::move(root)) {}
    muse::Ret exists(const muse::io::path_t& path) const override {
        std::ifstream file(smokeResourcePath(m_root, path), std::ios::binary);
        return muse::Ret(bool(file));
    }
    muse::RetVal<muse::ByteArray> readFile(const muse::io::path_t& path) const override {
        muse::ByteArray data;
        const muse::Ret ret = readFile(path, data);
        return ret ? muse::RetVal<muse::ByteArray>::make_ok(data) : muse::RetVal<muse::ByteArray>::make_ret(ret);
    }
    muse::Ret readFile(const muse::io::path_t& path, muse::ByteArray& data) const override {
        std::ifstream file(smokeResourcePath(m_root, path), std::ios::binary);
        if (!file) {
            std::cerr << "failed to read resource: " << path.toStdString() << "\n";
            return muse::Ret(muse::Ret::Code::BadData);
        }
        std::vector<uint8_t> content((std::istreambuf_iterator<char>(file)), {});
        if (file.bad()) {
            std::cerr << "failed while reading resource: " << path.toStdString() << "\n";
            return muse::Ret(muse::Ret::Code::BadData);
        }
        data = muse::ByteArray(content.data(), content.size());
        return muse::Ret(muse::Ret::Code::Ok);
    }
    muse::Ret remove(const muse::io::path_t&, bool) override { unsupportedSmokeOperation(__func__); }
    muse::Ret clear(const muse::io::path_t&) override { unsupportedSmokeOperation(__func__); }
    muse::Ret copy(const muse::io::path_t&, const muse::io::path_t&, bool) override { unsupportedSmokeOperation(__func__); }
    muse::Ret move(const muse::io::path_t&, const muse::io::path_t&, bool) override { unsupportedSmokeOperation(__func__); }
    muse::Ret makePath(const muse::io::path_t&) const override { unsupportedSmokeOperation(__func__); }
    muse::Ret makeLink(const muse::io::path_t&, const muse::io::path_t&) const override { unsupportedSmokeOperation(__func__); }
    muse::io::EntryType entryType(const muse::io::path_t&) const override { unsupportedSmokeOperation(__func__); }
    muse::RetVal<uint64_t> fileSize(const muse::io::path_t&) const override { unsupportedSmokeOperation(__func__); }
    muse::RetVal<muse::io::paths_t> scanFiles(const muse::io::path_t&, const std::vector<std::string>&,
                                              muse::io::ScanMode) const override { unsupportedSmokeOperation(__func__); }
    void setAttribute(const muse::io::path_t&, Attribute) const override { unsupportedSmokeOperation(__func__); }
    bool setPermissionsAllowedForAll(const muse::io::path_t&) const override { unsupportedSmokeOperation(__func__); }
    muse::Ret writeFile(const muse::io::path_t&, const muse::ByteArray&) override { unsupportedSmokeOperation(__func__); }
    muse::RetVal<muse::io::StreamId> openStream(const muse::io::path_t&, muse::io::OpenMode) override {
        unsupportedSmokeOperation(__func__);
    }
    muse::Ret writeToStream(muse::io::StreamId, const muse::ByteArray&, uint64_t) override { unsupportedSmokeOperation(__func__); }
    muse::Ret closeStream(muse::io::StreamId) override { unsupportedSmokeOperation(__func__); }
    muse::io::path_t canonicalFilePath(const muse::io::path_t&) const override { unsupportedSmokeOperation(__func__); }
    muse::io::path_t absolutePath(const muse::io::path_t&) const override { unsupportedSmokeOperation(__func__); }
    muse::io::path_t absoluteFilePath(const muse::io::path_t&) const override { unsupportedSmokeOperation(__func__); }
    muse::DateTime birthTime(const muse::io::path_t&) const override { unsupportedSmokeOperation(__func__); }
    muse::DateTime lastModified(const muse::io::path_t&) const override { unsupportedSmokeOperation(__func__); }
    muse::Ret isWritable(const muse::io::path_t&) const override { unsupportedSmokeOperation(__func__); }
private:
    std::string m_root;
};
