#include <fluidsynth.h>
#include <FLAC/stream_encoder.h>
#include <lame.h>
#include <ogg/ogg.h>
#include <vorbis/vorbisenc.h>
#include <emscripten/emscripten.h>
#include <algorithm>
#include <array>
#include <cstring>
#include <limits>
#include <string>
#include <vector>

namespace {
fluid_settings_t* settings = nullptr;
fluid_synth_t* synth = nullptr;
fluid_player_t* player = nullptr;
std::string error;
std::vector<uint8_t> encodedAudio;
size_t encodedPosition = 0;

FLAC__StreamEncoderWriteStatus writeFlac(const FLAC__StreamEncoder*, const FLAC__byte data[], size_t size,
                                         uint32_t, uint32_t, void*)
{
    if (size > std::numeric_limits<size_t>::max() - encodedPosition) return FLAC__STREAM_ENCODER_WRITE_STATUS_FATAL_ERROR;
    const size_t end = encodedPosition + size;
    if (end > encodedAudio.size()) encodedAudio.resize(end);
    std::memcpy(encodedAudio.data() + encodedPosition, data, size);
    encodedPosition = end;
    return FLAC__STREAM_ENCODER_WRITE_STATUS_OK;
}

FLAC__StreamEncoderSeekStatus seekFlac(const FLAC__StreamEncoder*, FLAC__uint64 offset, void*)
{
    if (offset > encodedAudio.size()) return FLAC__STREAM_ENCODER_SEEK_STATUS_ERROR;
    encodedPosition = static_cast<size_t>(offset);
    return FLAC__STREAM_ENCODER_SEEK_STATUS_OK;
}

FLAC__StreamEncoderTellStatus tellFlac(const FLAC__StreamEncoder*, FLAC__uint64* offset, void*)
{
    *offset = encodedPosition;
    return FLAC__STREAM_ENCODER_TELL_STATUS_OK;
}

int handleEvent(void*, fluid_midi_event_t* event)
{
    if (fluid_midi_event_get_type(event) == 0x90 && fluid_midi_event_get_velocity(event) > 0) {
        const int channel = fluid_midi_event_get_channel(event);
        fluid_preset_t* preset = fluid_synth_get_channel_preset(synth, channel);
        int soundfontId = 0, bank = 0, program = 0;
        if (!preset || fluid_synth_get_program(synth, channel, &soundfontId, &bank, &program) != FLUID_OK
            || fluid_preset_get_num(preset) != program
            || fluid_preset_get_banknum(preset) != (channel == 9 ? 128 : bank)) {
            if (error.empty()) error = "SoundFont does not contain a requested MIDI bank or program";
            return FLUID_FAILED;
        }
    }
    const int result = fluid_synth_handle_midi_event(synth, event);
    const int type = fluid_midi_event_get_type(event);
    const int channel = fluid_midi_event_get_channel(event);
    const int key = fluid_midi_event_get_key(event);
    if (result == FLUID_FAILED
        && (type == 0x80 || (type == 0x90 && fluid_midi_event_get_velocity(event) == 0))
        && channel >= 0 && channel < fluid_synth_count_midi_channels(synth) && key >= 0 && key <= 127) {
        // A one-shot sample may have finished before its valid note-off arrives.
        return FLUID_OK;
    }
    if (result != FLUID_OK && error.empty()) {
        error = "FluidSynth could not play MIDI event type "
                + std::to_string(type) + " on channel "
                + std::to_string(channel) + ", key "
                + std::to_string(key) + ", velocity "
                + std::to_string(fluid_midi_event_get_velocity(event));
    }
    return result;
}
}

extern "C" {
EMSCRIPTEN_KEEPALIVE void audio_close()
{
    if (player) delete_fluid_player(player);
    if (synth) delete_fluid_synth(synth);
    if (settings) delete_fluid_settings(settings);
    player = nullptr;
    synth = nullptr;
    settings = nullptr;
}

EMSCRIPTEN_KEEPALIVE const char* audio_error() { return error.c_str(); }

EMSCRIPTEN_KEEPALIVE const uint8_t* audio_result() { return encodedAudio.data(); }
EMSCRIPTEN_KEEPALIVE unsigned int audio_result_size() { return static_cast<unsigned int>(encodedAudio.size()); }
EMSCRIPTEN_KEEPALIVE void audio_result_clear()
{
    std::vector<uint8_t>().swap(encodedAudio);
    encodedPosition = 0;
}

EMSCRIPTEN_KEEPALIVE int audio_encode_flac(const uint8_t* pcm, unsigned int size, unsigned int sampleRate)
{
    error.clear();
    encodedAudio.clear();
    encodedPosition = 0;
    if (!pcm || !size || size % 4 || sampleRate < 8000 || sampleRate > 96000) {
        error = "invalid PCM data for FLAC encoding";
        return 1;
    }
    FLAC__StreamEncoder* encoder = FLAC__stream_encoder_new();
    if (!encoder) {
        error = "failed to create FLAC encoder";
        return 1;
    }
    const unsigned int frames = size / 4;
    if (!FLAC__stream_encoder_set_channels(encoder, 2)
        || !FLAC__stream_encoder_set_bits_per_sample(encoder, 16)
        || !FLAC__stream_encoder_set_sample_rate(encoder, sampleRate)
        || !FLAC__stream_encoder_set_total_samples_estimate(encoder, frames)
        || !FLAC__stream_encoder_set_compression_level(encoder, 5)
        || FLAC__stream_encoder_init_stream(encoder, writeFlac, seekFlac, tellFlac, nullptr, nullptr)
            != FLAC__STREAM_ENCODER_INIT_STATUS_OK) {
        error = "failed to initialize FLAC encoder";
        FLAC__stream_encoder_delete(encoder);
        return 1;
    }
    std::array<FLAC__int32, 2048> samples;
    for (unsigned int position = 0; position < frames;) {
        const unsigned int count = std::min<unsigned int>(1024, frames - position);
        for (unsigned int i = 0; i < count * 2; ++i) {
            const auto offset = (position * 2 + i) * 2;
            const unsigned int value = pcm[offset] | (static_cast<unsigned int>(pcm[offset + 1]) << 8);
            samples[i] = value >= 32768 ? static_cast<int>(value) - 65536 : static_cast<int>(value);
        }
        if (!FLAC__stream_encoder_process_interleaved(encoder, samples.data(), count)) {
            error = "failed to encode FLAC samples";
            FLAC__stream_encoder_delete(encoder);
            encodedAudio.clear();
            return 1;
        }
        position += count;
    }
    const bool finished = FLAC__stream_encoder_finish(encoder);
    FLAC__stream_encoder_delete(encoder);
    if (!finished || encodedAudio.empty()) {
        error = "failed to finalize FLAC encoding";
        encodedAudio.clear();
        return 1;
    }
    return 0;
}

EMSCRIPTEN_KEEPALIVE int audio_encode_mp3(const uint8_t* pcm, unsigned int size, unsigned int sampleRate)
{
    error.clear();
    encodedAudio.clear();
    encodedPosition = 0;
    if (!pcm || !size || size % 4 || sampleRate < 8000 || sampleRate > 96000) {
        error = "invalid PCM data for MP3 encoding";
        return 1;
    }
    lame_t encoder = lame_init();
    if (!encoder) {
        error = "failed to create MP3 encoder";
        return 1;
    }
    const auto fail = [&](const char* message) {
        error = message;
        lame_close(encoder);
        encodedAudio.clear();
        return 1;
    };
    const unsigned int frames = size / 4;
    lame_set_write_id3tag_automatic(encoder, 0);
    if (lame_set_num_channels(encoder, 2) < 0
        || lame_set_in_samplerate(encoder, static_cast<int>(sampleRate)) < 0
        || lame_set_brate(encoder, 128) < 0
        || lame_set_num_samples(encoder, frames) < 0
        || lame_set_bWriteVbrTag(encoder, 1) < 0
        || lame_init_params(encoder) < 0) {
        return fail("failed to initialize MP3 encoder");
    }
    std::array<short, 2048> samples;
    std::array<unsigned char, 10000> output;
    for (unsigned int position = 0; position < frames;) {
        const unsigned int count = std::min<unsigned int>(1024, frames - position);
        for (unsigned int i = 0; i < count * 2; ++i) {
            const auto offset = (position * 2 + i) * 2;
            const unsigned int value = pcm[offset] | (static_cast<unsigned int>(pcm[offset + 1]) << 8);
            samples[i] = static_cast<short>(value >= 32768 ? static_cast<int>(value) - 65536 : static_cast<int>(value));
        }
        const int written = lame_encode_buffer_interleaved(encoder, samples.data(), count, output.data(), output.size());
        if (written < 0) return fail("failed to encode MP3 samples");
        encodedAudio.insert(encodedAudio.end(), output.begin(), output.begin() + written);
        position += count;
    }
    const int written = lame_encode_flush(encoder, output.data(), output.size());
    if (written < 0) return fail("failed to finalize MP3 encoding");
    encodedAudio.insert(encodedAudio.end(), output.begin(), output.begin() + written);
    const size_t tagSize = lame_get_lametag_frame(encoder, output.data(), output.size());
    if (!tagSize || tagSize > output.size() || tagSize > encodedAudio.size()) {
        return fail("failed to finalize MP3 metadata");
    }
    std::copy_n(output.begin(), tagSize, encodedAudio.begin());
    lame_close(encoder);
    return 0;
}

EMSCRIPTEN_KEEPALIVE int audio_encode_ogg(const uint8_t* pcm, unsigned int size, unsigned int sampleRate)
{
    error.clear();
    encodedAudio.clear();
    encodedPosition = 0;
    if (!pcm || !size || size % 4 || sampleRate < 8000 || sampleRate > 96000) {
        error = "invalid PCM data for Ogg Vorbis encoding";
        return 1;
    }
    vorbis_info info;
    vorbis_info_init(&info);
    vorbis_comment comment;
    vorbis_comment_init(&comment);
    vorbis_dsp_state dsp {};
    vorbis_block block {};
    ogg_stream_state stream {};
    bool dspReady = false, blockReady = false, streamReady = false;
    const auto cleanup = [&]() {
        if (streamReady) ogg_stream_clear(&stream);
        if (blockReady) vorbis_block_clear(&block);
        if (dspReady) vorbis_dsp_clear(&dsp);
        vorbis_comment_clear(&comment);
        vorbis_info_clear(&info);
    };
    const auto fail = [&](const char* message) {
        error = message;
        cleanup();
        encodedAudio.clear();
        return 1;
    };
    if (vorbis_encode_init(&info, 2, sampleRate, -1, 128000, -1) != 0
        || vorbis_analysis_init(&dsp, &info) != 0) {
        return fail("failed to initialize Ogg Vorbis encoder");
    }
    dspReady = true;
    if (vorbis_block_init(&dsp, &block) != 0) return fail("failed to initialize Ogg Vorbis block");
    blockReady = true;
    static int serial = 0;
    serial = serial == std::numeric_limits<int>::max() ? 1 : serial + 1;
    if (ogg_stream_init(&stream, serial) != 0) return fail("failed to initialize Ogg stream");
    streamReady = true;
    ogg_packet header, comments, books;
    if (vorbis_analysis_headerout(&dsp, &comment, &header, &comments, &books) != 0
        || ogg_stream_packetin(&stream, &header) != 0
        || ogg_stream_packetin(&stream, &comments) != 0
        || ogg_stream_packetin(&stream, &books) != 0) {
        return fail("failed to write Ogg Vorbis headers");
    }
    ogg_page page;
    const auto appendPage = [&]() {
        encodedAudio.insert(encodedAudio.end(), page.header, page.header + page.header_len);
        encodedAudio.insert(encodedAudio.end(), page.body, page.body + page.body_len);
    };
    int status;
    while ((status = ogg_stream_flush(&stream, &page)) > 0) appendPage();
    if (status < 0) return fail("failed to write Ogg Vorbis headers");
    bool ended = false;
    const auto drain = [&]() {
        int blockStatus;
        while ((blockStatus = vorbis_analysis_blockout(&dsp, &block)) > 0) {
            if (vorbis_analysis(&block, nullptr) != 0 || vorbis_bitrate_addblock(&block) != 0) return false;
            ogg_packet packet;
            int packetStatus;
            while ((packetStatus = vorbis_bitrate_flushpacket(&dsp, &packet)) > 0) {
                if (ogg_stream_packetin(&stream, &packet) != 0) return false;
                int pageStatus;
                while ((pageStatus = ogg_stream_pageout(&stream, &page)) > 0) {
                    appendPage();
                    if (ogg_page_eos(&page)) ended = true;
                }
                if (pageStatus < 0) return false;
            }
            if (packetStatus < 0) return false;
        }
        return blockStatus == 0;
    };
    const unsigned int frames = size / 4;
    for (unsigned int position = 0; position < frames;) {
        const unsigned int count = std::min<unsigned int>(1024, frames - position);
        float** samples = vorbis_analysis_buffer(&dsp, count);
        if (!samples) return fail("failed to allocate Ogg Vorbis samples");
        for (unsigned int i = 0; i < count; ++i) {
            for (unsigned int channel = 0; channel < 2; ++channel) {
                const auto offset = ((position + i) * 2 + channel) * 2;
                const unsigned int value = pcm[offset] | (static_cast<unsigned int>(pcm[offset + 1]) << 8);
                const int sample = value >= 32768 ? static_cast<int>(value) - 65536 : static_cast<int>(value);
                samples[channel][i] = sample / 32768.0f;
            }
        }
        if (vorbis_analysis_wrote(&dsp, count) != 0 || !drain()) return fail("failed to encode Ogg Vorbis samples");
        position += count;
    }
    if (vorbis_analysis_wrote(&dsp, 0) != 0 || !drain() || !ended || encodedAudio.empty()) {
        return fail("failed to finalize Ogg Vorbis encoding");
    }
    cleanup();
    return 0;
}

EMSCRIPTEN_KEEPALIVE int audio_start(const void* midi, unsigned int size, int sampleRate)
{
    audio_close();
    error.clear();
    settings = new_fluid_settings();
    if (!settings
        || fluid_settings_setnum(settings, "synth.sample-rate", sampleRate) != FLUID_OK
        || fluid_settings_setint(settings, "synth.threadsafe-api", 0) != FLUID_OK
        || fluid_settings_setint(settings, "synth.reverb.active", 0) != FLUID_OK
        || fluid_settings_setint(settings, "synth.chorus.active", 0) != FLUID_OK
        || fluid_settings_setstr(settings, "player.timing-source", "sample") != FLUID_OK) {
        error = "FluidSynth configuration failed";
        audio_close();
        return 1;
    }
    synth = new_fluid_synth(settings);
    if (!synth || fluid_synth_sfload(synth, "/score-soundfont.sf2", 1) == FLUID_FAILED) {
        error = "failed to load SoundFont";
        audio_close();
        return 1;
    }
    player = new_fluid_player(synth);
    if (!player || fluid_player_add_mem(player, midi, size) != FLUID_OK
        || fluid_player_set_playback_callback(player, handleEvent, nullptr) != FLUID_OK
        || fluid_player_play(player) != FLUID_OK) {
        error = "failed to initialize MIDI playback";
        audio_close();
        return 1;
    }
    return 0;
}

EMSCRIPTEN_KEEPALIVE int audio_render(float* left, float* right, int frames)
{
    if (!player || !synth || frames <= 0) {
        error = "audio renderer is not initialized";
        return -1;
    }
    if (fluid_synth_write_float(synth, frames, left, 0, 1, right, 0, 1) != FLUID_OK) {
        error = "FluidSynth audio rendering failed";
        return -1;
    }
    if (!error.empty()) return -1;
    return fluid_player_get_status(player) == FLUID_PLAYER_DONE ? 0 : 1;
}
}
