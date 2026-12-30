#pragma once

#include <cmath>
#include "engraving/dom/excerpt.h"
#include "engraving/dom/segment.h"
#include "engraving/dom/tempotext.h"
#include "engraving/dom/timesig.h"
#include "global/serialization/json.h"

static muse::JsonArray metadataParts(const mu::engraving::Score* score)
{
    muse::JsonArray parts;
    for (const auto* part : score->parts()) {
        muse::JsonObject item;
        std::string name = part->longName().toStdString();
        name.erase(std::remove(name.begin(), name.end(), '\n'), name.end());
        item["name"] = name;
        item["program"] = part->midiProgram();
        item["instrumentId"] = part->instrumentId();
        item["instrumentName"] = part->instrumentName();
        item["lyricCount"] = part->lyricCount();
        item["harmonyCount"] = part->harmonyCount();
        item["hasPitchedStaff"] = part->hasPitchedStaff() ? "true" : "false";
        item["hasTabStaff"] = part->hasTabStaff() ? "true" : "false";
        item["hasDrumStaff"] = part->hasDrumStaff() ? "true" : "false";
        item["isVisible"] = part->show() ? "true" : "false";
        parts.append(item);
    }
    return parts;
}

static bool scoreMetadata(mu::engraving::MasterScore* score, const std::string& title,
                          std::string& result, std::string& error)
{
    using namespace mu::engraving;
    muse::JsonObject json;
    json["title"] = title;
    const auto text = [score](TextStyleType type) {
        const auto* value = score->getText(type);
        return value ? value->plainText() : muse::String();
    };
    const auto subtitle = text(TextStyleType::SUBTITLE);
    auto composer = text(TextStyleType::COMPOSER);
    auto poet = text(TextStyleType::LYRICIST);
    if (composer.empty()) composer = score->metaTag(u"composer");
    if (poet.empty()) poet = score->metaTag(u"lyricist");
    json["subtitle"] = subtitle;
    json["composer"] = composer;
    json["poet"] = poet;
    json["mscoreVersion"] = score->mscoreVersion();
    json["fileVersion"] = score->mscVersion();
    json["pages"] = static_cast<int>(score->npages());
    json["measures"] = static_cast<int>(score->nmeasures());
    json["hasLyrics"] = score->hasLyrics() ? "true" : "false";
    json["hasHarmonies"] = score->hasHarmonies() ? "true" : "false";
    json["keysig"] = score->keysig();
    json["previousSource"] = score->metaTag(u"source");
    json["duration"] = score->duration();
    json["lyrics"] = score->extractLyrics();
    std::string signature;
    const Segment* timeSegment = score->firstSegmentMM(SegmentType::TimeSig);
    if (timeSegment) {
        for (size_t track = 0; track < score->ntracks(); ++track) {
            const auto* item = timeSegment->element(static_cast<int>(track));
            if (!item) continue;
            if (item->isTimeSig()) {
                const auto* time = toTimeSig(item);
                signature = std::to_string(time->numerator()) + "/" + std::to_string(time->denominator());
            }
            break;
        }
    }
    json["timesig"] = signature;
    int tempo = 0;
    muse::String tempoText;
    for (const Segment* segment = score->firstSegmentMM(SegmentType::All); segment; segment = segment->next1MM()) {
        for (const auto* item : segment->annotations()) {
            if (item && item->isTempoText()) {
                const auto* marker = toTempoText(item);
                tempo = static_cast<int>(std::lround(marker->tempo().toBPM().val));
                tempoText = marker->xmlText();
            }
        }
    }
    json["tempo"] = tempo;
    json["tempoText"] = tempoText;
    json["parts"] = metadataParts(score);
    muse::JsonObject page;
    page["height"] = static_cast<int>(std::lround(score->style().styleD(Sid::pageHeight) * INCH));
    page["width"] = static_cast<int>(std::lround(score->style().styleD(Sid::pageWidth) * INCH));
    page["twosided"] = score->style().styleB(Sid::pageTwosided) ? "true" : "false";
    json["pageFormat"] = page;
    muse::JsonArray titles, subtitles, composers, poets;
    score->scanElements([&](EngravingItem* item) {
        if (!item || !item->isTextBase()) return;
        const auto* value = toTextBase(item);
        switch (value->textStyleType()) {
        case TextStyleType::TITLE: titles.append(value->plainText()); break;
        case TextStyleType::SUBTITLE: subtitles.append(value->plainText()); break;
        case TextStyleType::COMPOSER: composers.append(value->plainText()); break;
        case TextStyleType::LYRICIST: poets.append(value->plainText()); break;
        default: break;
        }
    });
    muse::JsonObject frames;
    frames["titles"] = titles;
    frames["subtitles"] = subtitles;
    frames["composers"] = composers;
    frames["poets"] = poets;
    json["textFramesData"] = frames;
    muse::JsonArray excerpts;
    const auto& scoreExcerpts = score->excerpts();
    for (size_t index = 0; index < scoreExcerpts.size(); ++index) {
        const auto* excerpt = scoreExcerpts[index];
        if (!excerpt || !excerpt->excerptScore()) {
            error = "score excerpt is unavailable";
            return false;
        }
        muse::JsonObject entry;
        entry["id"] = static_cast<int>(index);
        entry["title"] = excerpt->name();
        entry["parts"] = metadataParts(excerpt->excerptScore());
        excerpts.append(entry);
    }
    json["excerpts"] = excerpts;
    const auto bytes = muse::JsonDocument(json).toJson(muse::JsonDocument::Format::Compact);
    result.assign(bytes.constChar(), bytes.size());
    return true;
}
