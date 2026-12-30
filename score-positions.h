#pragma once

#include <cmath>
#include <limits>
#include <unordered_map>
#include <unordered_set>
#include "engraving/dom/measure.h"
#include "engraving/dom/page.h"
#include "engraving/dom/repeatlist.h"
#include "engraving/dom/segment.h"
#include "engraving/dom/system.h"
#include "global/serialization/json.h"

static bool scorePositions(mu::engraving::MasterScore* score, bool segments,
                           std::string& result, std::string& error)
{
    using namespace mu::engraving;
    if (score->pages().empty()) {
        error = "score has no pages";
        return false;
    }
    muse::JsonArray elements, events;
    std::unordered_map<const void*, int> ids;
    std::unordered_set<const Segment*> emptySegments;
    auto addElement = [&](const void* item, double x, double y, double width, double height, const Page* page) {
        if (!page) {
            error = "score element has no page";
            return false;
        }
        const auto pageIndex = score->pageIdx(page);
        if (pageIndex >= score->npages() || !std::isfinite(x) || !std::isfinite(y)
            || !std::isfinite(width) || !std::isfinite(height)) {
            error = "score element has invalid layout";
            return false;
        }
        const int id = static_cast<int>(elements.size());
        ids.emplace(item, id);
        muse::JsonObject element;
        element["id"] = id;
        element["x"] = x;
        element["y"] = y;
        element["sx"] = width;
        element["sy"] = height;
        element["page"] = static_cast<int>(pageIndex);
        elements.append(element);
        return true;
    };
    for (Measure* measure = score->firstMeasureMM(); measure; measure = measure->nextMeasureMM()) {
        const System* system = measure->system();
        if (!system) {
            error = "score measure has no layout system";
            return false;
        }
        if (!segments) {
            if (!addElement(measure, measure->pagePos().x(), system->pagePos().y(),
                            measure->ldata()->bbox().width(), system->height(), system->page())) return false;
        } else {
            for (Segment* segment = measure->first(SegmentType::ChordRest); segment;
                 segment = segment->next(SegmentType::ChordRest)) {
                double width = 0;
                for (size_t track = 0; track < score->ntracks(); ++track) {
                    const EngravingItem* item = segment->element(static_cast<int>(track));
                    if (item && item->ldata()->bbox().isValid()) {
                        width = std::max(width, item->ldata()->bbox().width());
                    }
                }
                if (width <= 0) emptySegments.insert(segment);
                if (!addElement(segment, static_cast<int>(segment->pagePos().x()),
                                static_cast<int>(segment->pagePos().y()), width, system->height(), system->page())) {
                    return false;
                }
            }
        }
    }
    score->setExpandRepeats(true);
    const RepeatList& repeats = score->repeatList();
    auto addEvent = [&](const void* item, int tick) {
        const auto found = ids.find(item);
        if (found == ids.end()) {
            error = "playback event has no corresponding displayed element";
            return false;
        }
        const double millis = repeats.utick2utime(tick) * 1000;
        if (!std::isfinite(millis) || millis < 0 || millis > std::numeric_limits<int>::max()) {
            error = "playback event has invalid time";
            return false;
        }
        muse::JsonObject event;
        event["elid"] = found->second;
        event["position"] = static_cast<int>(std::lround(millis));
        events.append(event);
        return true;
    };
    for (const RepeatSegment* repeat : repeats) {
        const int end = repeat->endTick();
        const int offset = repeat->utick - repeat->tick;
        for (Measure* measure = score->tick2measureMM(Fraction::fromTicks(repeat->tick));
             measure; measure = measure->nextMeasureMM()) {
            if (segments) {
                for (Segment* segment = measure->first(SegmentType::ChordRest); segment;
                     segment = segment->next(SegmentType::ChordRest)) {
                    if (emptySegments.count(segment)) continue;
                    if (!addEvent(segment, segment->tick().ticks() + offset)) return false;
                }
            } else if (!addEvent(measure, measure->tick().ticks() + offset)) {
                return false;
            }
            if (measure->endTick().ticks() >= end) break;
        }
    }
    muse::JsonObject page;
    page["width"] = score->pages().front()->width();
    page["height"] = score->pages().front()->height();
    muse::JsonObject json;
    json["elements"] = elements;
    json["events"] = events;
    json["pageSize"] = page;
    const auto bytes = muse::JsonDocument(json).toJson(muse::JsonDocument::Format::Compact);
    result.assign(bytes.constChar(), bytes.size());
    return true;
}
