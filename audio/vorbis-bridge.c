#include <limits.h>

#define STB_VORBIS_HEADER_ONLY
#include "stb_vorbis.c"

int vorbis_decode_memory(const unsigned char* data, unsigned int size, short** output,
                         unsigned int* channels, unsigned int* sample_rate)
{
    if (size > INT_MAX) return -1;
    int channel_count = 0;
    int rate = 0;
    const int samples = stb_vorbis_decode_memory(data, (int)size, &channel_count, &rate, output);
    if (channels) *channels = (unsigned int)channel_count;
    if (sample_rate) *sample_rate = (unsigned int)rate;
    return samples;
}
