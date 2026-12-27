#pragma once
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>

typedef enum { SpeakerStatusIdle, SpeakerStatusPlaying, SpeakerStatusDraining } SpeakerStatus;
enum { SpeakerPcmFormat_16kHz_16bit = 1 };
bool speaker_stream_open(int format, int volume);
uint32_t speaker_stream_write(const void* data, uint32_t length);
void speaker_stream_close(void);
void speaker_stop(void);
SpeakerStatus speaker_get_status(void);
typedef void (*AppTimer)(void*);
AppTimer* app_timer_register(int delay, AppTimer callback, void* context);
void app_timer_cancel(AppTimer* timer);
