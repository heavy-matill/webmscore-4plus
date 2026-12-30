#pragma once

#include <cmath>
#include <cstdint>
#include <map>
#include <set>
#include <string>
#include <vector>

#include "engraving/compat/midi/compatmidirender.h"
#include "engraving/compat/midi/pausemap.h"
#include "engraving/dom/chordrest.h"
#include "engraving/dom/key.h"
#include "engraving/dom/lyrics.h"
#include "engraving/dom/masterscore.h"
#include "engraving/dom/note.h"
#include "engraving/dom/part.h"
#include "engraving/dom/rehearsalmark.h"
#include "engraving/dom/repeatlist.h"
#include "engraving/dom/sig.h"
#include "engraving/dom/staff.h"
#include "engraving/dom/synthesizerstate.h"
#include "engraving/dom/tempo.h"

// Uses MuseScore's compatibility playback renderer; writes a Standard MIDI File.
class MidiExport {
public:
    bool render(mu::engraving::MasterScore* score, std::vector<uint8_t>& output, std::string& error,
                bool expandRepeats, bool exportRPNs) {
        using namespace mu::engraving;
        if (score->nstaves() == 0 || score->nstaves() > 65534) {
            error = "MIDI export requires between 1 and 65534 staves";
            return false;
        }
        std::vector<Track> tracks(score->nstaves() + 1);
        EventsHolder events;
        CompatMidiRendererInternal::Context context;
        context.eachStringHasChannel = false;
        context.instrumentsHaveEffects = false;
        context.harmonyChannelSetting = CompatMidiRendererInternal::HarmonyChannelSetting::DEFAULT;
        context.sndController = CompatMidiRender::getControllerForSnd(score, score->synthesizerState().ccToUse());
        context.useDefaultArticulations = false;
        context.applyCaesuras = true;
        CompatMidiRender::renderScore(score, events, context, expandRepeats);

        for (const RepeatSegment* segment : score->repeatList()) {
            const int start = segment->tick;
            const int end = segment->endTick();
            const int offset = segment->utick - start;
            const auto* signatures = score->sigmap();
            for (auto it = signatures->lower_bound(start); it != signatures->lower_bound(end); ++it) {
                const Fraction signature(it->second.timesig());
                const int denominator = signature.denominator();
                if (denominator < 1 || (denominator & (denominator - 1)) || signature.numerator() < 1
                    || signature.numerator() > 255) {
                    error = "MIDI export encountered an unsupported time signature";
                    return false;
                }
                int power = 0;
                for (int d = denominator; d > 1; d >>= 1) ++power;
                if (power > 255) { error = "MIDI time signature denominator is too large"; return false; }
                const int tick = CompatMidiRender::tick(context, it->first + offset);
                meta(tracks[0], tick, META_TIME_SIGNATURE,
                     { static_cast<uint8_t>(signature.numerator()), static_cast<uint8_t>(power), 24, 8 });
            }
        }
        const TempoMap* tempos = context.pauseMap->tempomapWithPauses();
        if (!tempos) { error = "MIDI tempo map is unavailable"; return false; }
        const double multiplier = tempos->tempoMultiplier().val;
        for (auto it = tempos->cbegin(); it != tempos->cend(); ++it) {
            const double micros = 1000000.0 * multiplier / it->second.tempo.val;
            if (!std::isfinite(micros) || micros < 1 || micros > 0xffffff) {
                error = "MIDI export encountered an unsupported tempo";
                return false;
            }
            const int value = static_cast<int>(std::lround(micros));
            meta(tracks[0], it->first, META_TEMPO,
                 { static_cast<uint8_t>(value >> 16), static_cast<uint8_t>(value >> 8), static_cast<uint8_t>(value) });
        }

        for (size_t staffIndex = 0; staffIndex < score->nstaves(); ++staffIndex) {
            Staff* staff = score->staff(staffIndex);
            Part* part = staff->part();
            Track& track = tracks[staffIndex + 1];
            const int trackPort = part->midiPort();
            if (trackPort < 0 || trackPort > 127) {
                error = "MIDI export encountered an invalid port";
                return false;
            }
            meta(track, 0, META_TRACK_NAME, utf8(staff->partName()));
            meta(track, 0, META_PORT_CHANGE, { static_cast<uint8_t>(trackPort) });
            bool initialKey = false;
            const auto* keys = staff->keyList();
            for (const RepeatSegment* segment : score->repeatList()) {
                const int start = segment->tick;
                const int end = segment->endTick();
                const int offset = segment->utick - start;
                for (auto it = keys->lower_bound(start); it != keys->lower_bound(end); ++it) {
                    const int tick = CompatMidiRender::tick(context, it->first + offset);
                    meta(track, tick, META_KEY_SIGNATURE, { static_cast<uint8_t>(it->second.concertKey()), 0 });
                    if (it->first + offset == 0) initialKey = true;
                }
            }
            if (!initialKey) meta(track, 0, META_KEY_SIGNATURE, { 0, 0 });

            std::set<std::pair<int, int>> initialized;
            for (const auto& pair : part->instruments()) {
                for (const InstrChannel* instrumentChannel : pair.second->channel()) {
                    const InstrChannel* playbackChannel = score->playbackChannel(instrumentChannel);
                    if (!playbackChannel) { error = "MIDI playback channel is unavailable"; return false; }
                    const int port = score->midiPort(playbackChannel->channel());
                    const int channel = score->midiChannel(playbackChannel->channel());
                    if (port != trackPort || channel < 0 || channel > 15) {
                        error = "MIDI export does not support this instrument port or channel";
                        return false;
                    }
                    if (!initialized.emplace(port, channel).second) continue;
                    if (staff->isTop()) {
                        channelMessage(track, 0, ME_CONTROLLER, channel, CTRL_RESET_ALL_CTRL, 0);
                        if (channel != 9 && exportRPNs) {
                            channelMessage(track, 0, ME_CONTROLLER, channel, CTRL_LRPN, 0);
                            channelMessage(track, 0, ME_CONTROLLER, channel, CTRL_HRPN, 0);
                            channelMessage(track, 0, ME_CONTROLLER, channel, CTRL_HDATA, 12);
                            channelMessage(track, 0, ME_CONTROLLER, channel, CTRL_LRPN, 127);
                            channelMessage(track, 0, ME_CONTROLLER, channel, CTRL_HRPN, 127);
                        }
                        if (playbackChannel->program() >= 0) {
                            channelMessage(track, 0, ME_PROGRAM, channel, playbackChannel->program());
                        }
                        channelMessage(track, 0, ME_CONTROLLER, channel, CTRL_VOLUME, playbackChannel->volume());
                        channelMessage(track, 0, ME_CONTROLLER, channel, CTRL_PANPOT, playbackChannel->pan());
                        channelMessage(track, 0, ME_CONTROLLER, channel, CTRL_REVERB_SEND, playbackChannel->reverb());
                        channelMessage(track, 0, ME_CONTROLLER, channel, CTRL_CHORUS_SEND, playbackChannel->chorus());
                    }
                    for (size_t index = 0; index < events.size(); ++index) {
                        for (const auto& item : events[index]) {
                            const NPlayEvent& event = item.second;
                            if (event.isMuted()) continue;
                            const int tick = CompatMidiRender::tick(context, item.first);
                            if (event.discard() == staffIndex + 1 && event.velo() > 0) {
                                channelMessage(track, tick, ME_NOTEON, channel, event.pitch(), 0);
                            }
                            if (event.getOriginatingStaff() != staffIndex || (event.discard() && event.velo() == 0)) continue;
                            if (!exportRPNs && event.type() == ME_CONTROLLER && event.portamento()) continue;
                            if (score->midiPort(event.channel()) != port || score->midiChannel(event.channel()) != channel) continue;
                            if (event.type() == ME_NOTEON && !exportRPNs && event.portamento()) {
                                if (!event.note()) { error = "MIDI portamento note is unavailable"; return false; }
                                channelMessage(track, tick, ME_NOTEON, channel, event.note()->pitch(), event.velo());
                            } else if (event.type() == ME_NOTEON || event.type() == ME_NOTEOFF || event.type() == ME_PITCHBEND) {
                                channelMessage(track, tick, event.type(), channel, event.dataA(), event.dataB());
                            } else if (event.type() == ME_CONTROLLER) {
                                if (event.controller() == CTRL_PROGRAM) {
                                    channelMessage(track, tick, ME_PROGRAM, channel, event.value());
                                } else if (event.controller() == CTRL_PRESS) {
                                    channelMessage(track, tick, ME_AFTERTOUCH, channel, event.value());
                                } else {
                                    channelMessage(track, tick, ME_CONTROLLER, channel, event.controller(), event.value());
                                }
                            } else {
                                error = "MIDI export encountered an unsupported playback event";
                                return false;
                            }
                        }
                    }
                }
            }
            for (const RepeatSegment* segment : score->repeatList()) {
                const int end = segment->endTick();
                const int offset = segment->utick - segment->tick;
                for (Segment* s = segment->firstMeasure()->first(SegmentType::ChordRest);
                     s && s->tick().ticks() < end; s = s->next1(SegmentType::ChordRest)) {
                    for (track_idx_t t = part->startTrack(); t < part->endTrack(); ++t) {
                        ChordRest* chord = toChordRest(s->element(t));
                        if (!chord) continue;
                        for (const Lyrics* lyric : chord->lyrics()) {
                            auto text = lyric->plainText().toStdString();
                            if ((lyric->syllabic() == LyricsSyllabic::SINGLE || lyric->syllabic() == LyricsSyllabic::END)
                                && (text.empty() || text.back() != ' ')) text += ' ';
                            meta(track, CompatMidiRender::tick(context, chord->tick().ticks() + offset),
                                 META_LYRIC, std::vector<uint8_t>(text.begin(), text.end()));
                        }
                    }
                }
                if (staffIndex == 0) {
                    for (Segment* s = segment->firstMeasure()->first(Segment::CHORD_REST_OR_TIME_TICK_TYPE);
                         s && s->tick().ticks() < end; s = s->next1(Segment::CHORD_REST_OR_TIME_TICK_TYPE)) {
                        for (EngravingItem* item : s->annotations()) {
                            if (!item->isRehearsalMark()) continue;
                            const auto text = toRehearsalMark(item)->plainText().toStdString();
                            meta(tracks[0], CompatMidiRender::tick(context, s->tick().ticks() + offset),
                                 META_MARKER, std::vector<uint8_t>(text.begin(), text.end()));
                        }
                    }
                }
            }
        }
        return writeFile(tracks, output, error);
    }

private:
    using Bytes = std::vector<uint8_t>;
    using Track = std::multimap<int, Bytes>;

    static Bytes utf8(const muse::String& text) {
        const auto value = text.toStdString();
        return Bytes(value.begin(), value.end());
    }
    static void variable(Bytes& output, uint32_t value) {
        uint8_t bytes[4];
        size_t count = 0;
        bytes[count++] = value & 0x7f;
        while ((value >>= 7) != 0) bytes[count++] = (value & 0x7f) | 0x80;
        while (count) output.push_back(bytes[--count]);
    }
    static void meta(Track& track, int tick, uint8_t type, const Bytes& payload) {
        if (payload.size() > 0x0fffffff) {
            track.emplace(tick, Bytes {});
            return;
        }
        Bytes event { 0xff, type };
        variable(event, static_cast<uint32_t>(payload.size()));
        event.insert(event.end(), payload.begin(), payload.end());
        track.emplace(tick, std::move(event));
    }
    static void channelMessage(Track& track, int tick, int type, int channel, int a, int b = -1) {
        if (channel < 0 || channel > 15 || a < 0 || a > 127 || b > 127 || b < -1) {
            track.emplace(tick, Bytes {});
            return;
        }
        Bytes event { static_cast<uint8_t>(type | channel), static_cast<uint8_t>(a) };
        if (b >= 0) event.push_back(static_cast<uint8_t>(b));
        track.emplace(tick, std::move(event));
    }
    static void write16(Bytes& output, uint16_t value) {
        output.push_back(value >> 8);
        output.push_back(value);
    }
    static void write32(Bytes& output, uint32_t value) {
        output.push_back(value >> 24);
        output.push_back(value >> 16);
        output.push_back(value >> 8);
        output.push_back(value);
    }
    static bool writeFile(const std::vector<Track>& tracks, Bytes& output, std::string& error) {
        using namespace mu::engraving;
        output = { 'M', 'T', 'h', 'd' };
        write32(output, 6);
        write16(output, 1);
        write16(output, static_cast<uint16_t>(tracks.size()));
        write16(output, Constants::DIVISION);
        for (const Track& track : tracks) {
            Bytes data;
            int previous = 0;
            for (const auto& event : track) {
                if (event.second.empty()) { error = "MIDI event data is out of range"; return false; }
                if (event.first < previous || static_cast<uint64_t>(event.first - previous) > 0x0fffffff) {
                    error = "MIDI event timing is out of range"; return false;
                }
                for (size_t i = 1; i < event.second.size() && event.second[0] != 0xff; ++i) {
                    if (event.second[i] > 127) { error = "MIDI event data is out of range"; return false; }
                }
                variable(data, static_cast<uint32_t>(event.first - previous));
                data.insert(data.end(), event.second.begin(), event.second.end());
                previous = event.first;
            }
            data.insert(data.end(), { 0, 0xff, META_EOT, 0 });
            if (data.size() > 0xffffffffu) { error = "MIDI track is too large"; return false; }
            output.insert(output.end(), { 'M', 'T', 'r', 'k' });
            write32(output, static_cast<uint32_t>(data.size()));
            output.insert(output.end(), data.begin(), data.end());
        }
        return true;
    }
};
