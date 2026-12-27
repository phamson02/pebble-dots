#pragma once

#include <pebble.h>

void sound_receive(const uint8_t* data, uint16_t length, bool first, bool last);
void sound_stop(void);
// Also stops the phone.
void sound_cancel(void);
// The phone ended the reading before its last piece.
void sound_ended(bool failed);
bool sound_playing(void);
int sound_volume(void);
void sound_set_volume(int volume);
