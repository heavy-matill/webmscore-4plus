#pragma once

#include "smoke-services.h"
#include "global/iapplication.h"
#include "importexport/musicxml/imusicxmlconfiguration.h"

class MusicXmlConfiguration final : public mu::iex::musicxml::IMusicXmlConfiguration {
public:
    bool importBreaks() const override { return true; }
    void setImportBreaks(bool) override { unsupportedSmokeOperation(__func__); }
    muse::async::Channel<bool> importBreaksChanged() const override { unsupportedSmokeOperation(__func__); }
    bool importLayout() const override { return true; }
    void setImportLayout(bool) override { unsupportedSmokeOperation(__func__); }
    muse::async::Channel<bool> importLayoutChanged() const override { unsupportedSmokeOperation(__func__); }
    bool exportLayout() const override { return true; }
    void setExportLayout(bool) override { unsupportedSmokeOperation(__func__); }
    bool exportMu3Compat() const override { return false; }
    void setExportMu3Compat(bool) override { unsupportedSmokeOperation(__func__); }
    MusicXmlExportBreaksType exportBreaksType() const override { return MusicXmlExportBreaksType::All; }
    void setExportBreaksType(MusicXmlExportBreaksType) override { unsupportedSmokeOperation(__func__); }
    bool exportInvisibleElements() const override { return false; }
    void setExportInvisibleElements(bool) override { unsupportedSmokeOperation(__func__); }
    bool needUseDefaultFont() const override { return false; }
    void setNeedUseDefaultFont(bool) override { unsupportedSmokeOperation(__func__); }
    muse::async::Channel<bool> needUseDefaultFontChanged() const override { unsupportedSmokeOperation(__func__); }
    void setNeedUseDefaultFontOverride(std::optional<bool>) override { unsupportedSmokeOperation(__func__); }
    bool needAskAboutApplyingNewStyle() const override { unsupportedSmokeOperation(__func__); }
    void setNeedAskAboutApplyingNewStyle(bool) override { unsupportedSmokeOperation(__func__); }
    muse::async::Channel<bool> needAskAboutApplyingNewStyleChanged() const override { unsupportedSmokeOperation(__func__); }
    bool inferTextType() const override { return false; }
    void setInferTextType(bool) override { unsupportedSmokeOperation(__func__); }
    muse::async::Channel<bool> inferTextTypeChanged() const override { unsupportedSmokeOperation(__func__); }
    void setInferTextTypeOverride(std::optional<bool>) override { unsupportedSmokeOperation(__func__); }
};

class MusicXmlApplication final : public muse::IApplication {
public:
    muse::String name() const override { unsupportedSmokeOperation(__func__); }
    muse::String title() const override { unsupportedSmokeOperation(__func__); }
    bool unstable() const override { unsupportedSmokeOperation(__func__); }
    muse::Version version() const override { return muse::Version(4, 7, 8); }
    muse::Version fullVersion() const override { unsupportedSmokeOperation(__func__); }
    muse::String build() const override { unsupportedSmokeOperation(__func__); }
    muse::String revision() const override { return u"f40e0764"; }
    RunMode runMode() const override { unsupportedSmokeOperation(__func__); }
    bool noGui() const override { return true; }
    void setup() override { unsupportedSmokeOperation(__func__); }
    void finish() override { unsupportedSmokeOperation(__func__); }
    void restart() override { unsupportedSmokeOperation(__func__); }
    muse::modularity::ContextPtr setupNewContext() override { unsupportedSmokeOperation(__func__); }
    int contextCount() const override { unsupportedSmokeOperation(__func__); }
    std::vector<muse::modularity::ContextPtr> contexts() const override { unsupportedSmokeOperation(__func__); }
    const muse::modularity::ContextPtr iocContext() const override { unsupportedSmokeOperation(__func__); }
    muse::modularity::ModulesIoC* ioc() const override { unsupportedSmokeOperation(__func__); }
    void processEvents() override { unsupportedSmokeOperation(__func__); }
};
