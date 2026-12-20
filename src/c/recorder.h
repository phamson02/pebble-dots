#pragma once

#include <pebble.h>

MicCaptureStartResult recorder_start(void (*failed)(const char* error));
void recorder_stop(void);
void recorder_cancel(void);
void recorder_flush(void (*sent)(void));
void recorder_phone_ready(void);
void recorder_packet_done(bool sent);
