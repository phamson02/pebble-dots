#pragma once

#include <pebble.h>

// Asks the phone to read a message aloud. If that fails, a notice says so.
void sound_read(int32_t number);
void sound_receive(int32_t reading, const uint8_t* data, uint16_t length, bool first, bool last);
void sound_stop(void);
// Also stops the phone.
void sound_cancel(void);
// The phone ended the reading before its last piece.
void sound_ended(int32_t reading, bool failed);
// The phone didn't acknowledge the request.
void sound_request_failed(int32_t reading);
bool sound_playing(void);
int sound_volume(void);
void sound_set_volume(int volume);
