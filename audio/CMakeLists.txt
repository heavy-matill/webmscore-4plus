cmake_minimum_required(VERSION 3.16)
project(score_audio LANGUAGES C CXX)

include("${CMAKE_CURRENT_LIST_DIR}/../MuseScore/src/framework/audio/thirdparty/fluidsynth/fluidsynth.cmake")

set(FLAC_DIR "${CMAKE_CURRENT_LIST_DIR}/../MuseScore/src/framework/audio/thirdparty/flac/flac-1.4.3")
include("${CMAKE_CURRENT_LIST_DIR}/../MuseScore/src/framework/audio/thirdparty/flac/GetFlacCompileInfo.cmake")
set(PROJECT_VERSION "1.4.3")
configure_file("${FLAC_DIR}/config.cmake.h.in" "${CMAKE_CURRENT_BINARY_DIR}/flac-config/config.h")
set(FLAC_SRC "${FLAC_DIR}/src/libFLAC")
add_library(score-flac STATIC
    ${FLAC_SRC}/bitmath.c ${FLAC_SRC}/bitreader.c ${FLAC_SRC}/bitwriter.c
    ${FLAC_SRC}/cpu.c ${FLAC_SRC}/crc.c ${FLAC_SRC}/fixed.c
    ${FLAC_SRC}/fixed_intrin_avx2.c ${FLAC_SRC}/fixed_intrin_sse2.c
    ${FLAC_SRC}/fixed_intrin_sse42.c ${FLAC_SRC}/fixed_intrin_ssse3.c
    ${FLAC_SRC}/float.c ${FLAC_SRC}/format.c ${FLAC_SRC}/lpc.c
    ${FLAC_SRC}/lpc_intrin_avx2.c ${FLAC_SRC}/lpc_intrin_fma.c
    ${FLAC_SRC}/lpc_intrin_neon.c ${FLAC_SRC}/lpc_intrin_sse2.c
    ${FLAC_SRC}/lpc_intrin_sse41.c ${FLAC_SRC}/md5.c ${FLAC_SRC}/memory.c
    ${FLAC_SRC}/metadata_iterators.c ${FLAC_SRC}/metadata_object.c
    ${FLAC_SRC}/stream_decoder.c ${FLAC_SRC}/stream_encoder.c
    ${FLAC_SRC}/stream_encoder_framing.c ${FLAC_SRC}/stream_encoder_intrin_avx2.c
    ${FLAC_SRC}/stream_encoder_intrin_sse2.c ${FLAC_SRC}/stream_encoder_intrin_ssse3.c
    ${FLAC_SRC}/window.c)
target_include_directories(score-flac PUBLIC "${FLAC_DIR}/include"
    PRIVATE "${FLAC_SRC}/include" "${CMAKE_CURRENT_BINARY_DIR}/flac-config")
target_compile_definitions(score-flac PUBLIC FLAC__NO_DLL PRIVATE HAVE_CONFIG_H FLAC__NO_ASM)

set(LAME_DIR "${CMAKE_CURRENT_LIST_DIR}/../MuseScore/src/framework/audio/thirdparty/lame")
aux_source_directory("${LAME_DIR}/libmp3lame" LAME_SOURCES)
aux_source_directory("${LAME_DIR}/libmp3lame/vector" LAME_SOURCES)
aux_source_directory("${LAME_DIR}/mpglib" LAME_SOURCES)
add_library(score-lame STATIC ${LAME_SOURCES})
target_include_directories(score-lame PUBLIC "${LAME_DIR}/include"
    PRIVATE "${LAME_DIR}/libmp3lame" "${LAME_DIR}/mpglib" "${LAME_DIR}")
target_compile_definitions(score-lame PRIVATE HAVE_STDINT_H HAVE_MPGLIB DECODE_ON_THE_FLY
    USE_FAST_LOG TAKEHIRO_IEEE754_HACK STDC_HEADERS ieee754_float32_t=float)

set(STB_DIR "${CMAKE_CURRENT_LIST_DIR}/../MuseScore/src/framework/audio/thirdparty/stb")
add_executable(score-audio audio-engine.cpp vorbis-bridge.c "${STB_DIR}/stb_vorbis.c" ${FLUIDSYNTH_SRC})
target_include_directories(score-audio PRIVATE ${FLUIDSYNTH_INC} "${STB_DIR}")
target_compile_definitions(score-audio PRIVATE NO_GLIB NO_THREADS EXTERN_VORBIS_SUPPORT)
target_compile_options(score-audio PRIVATE -sUSE_VORBIS=1)
target_link_libraries(score-audio PRIVATE score-flac score-lame)
target_link_options(score-audio PRIVATE
    --no-entry -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createAudioEngine
    -sENVIRONMENT=web,worker,node -sALLOW_MEMORY_GROWTH=1 -sFORCE_FILESYSTEM=1 -sUSE_VORBIS=1
    "-sEXPORTED_FUNCTIONS=['_malloc','_free','_audio_start','_audio_render','_audio_close','_audio_error','_audio_encode_flac','_audio_encode_mp3','_audio_encode_ogg','_audio_result','_audio_result_size','_audio_result_clear']"
    "-sEXPORTED_RUNTIME_METHODS=['FS','UTF8ToString','HEAPU8','HEAPF32']")
set_target_properties(score-audio PROPERTIES SUFFIX ".mjs")
